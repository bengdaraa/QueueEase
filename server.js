import http from 'node:http';
import os from 'node:os';
import { createHmac, randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import express from 'express';
import QRCode from 'qrcode';
import { Server } from 'socket.io';
import { openDb } from './db.js';
import { createQueue, customerView, staffView, QueueError } from './queue.js';

const DAY_MS = 24 * 60 * 60_000;
const SHIFT_MS = 12 * 60 * 60_000;
const publicDir = fileURLToPath(new URL('./public', import.meta.url));

const readCookies = (header = '') => Object.fromEntries(
  header.split(';').filter((c) => c.includes('=')).map((c) => {
    const i = c.indexOf('=');
    return [c.slice(0, i).trim(), c.slice(i + 1).trim()];
  }));

const safeEqual = (a, b) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

function hashPin(pin, salt = randomBytes(16).toString('hex')) {
  return `${salt}:${scryptSync(pin, salt, 32).toString('hex')}`;
}

function validateVenue(body = {}) {
  const name = String(body.name ?? '').trim();
  const avg = Number(body.avgServiceMins);
  const time = /^([01]\d|2[0-3]):[0-5]\d$/;
  if (!name || name.length > 80) throw new QueueError('Enter a venue name (up to 80 characters).', 400);
  if (!Number.isInteger(avg) || avg < 1 || avg > 240) {
    throw new QueueError('Average service time must be 1 to 240 whole minutes.', 400);
  }
  if (!time.test(body.opensAt) || !time.test(body.closesAt)) {
    throw new QueueError('Enter opening and closing times.', 400);
  }
  return [name, avg, body.opensAt, body.closesAt];
}

function lanAddress() {
  return Object.values(os.networkInterfaces()).flat()
    .find((i) => i.family === 'IPv4' && !i.internal)?.address;
}

export async function createApp({ db, secret = randomBytes(32).toString('hex'), publicUrl, ...queueOptions }) {
  const queue = createQueue(db, queueOptions);
  const app = express();
  const server = http.createServer(app);
  const io = new Server(server);

  app.set('trust proxy', 1);
  app.use(express.json({ limit: '10kb' }));
  app.use(express.static(publicDir));

  // ---- Helpers ----

  const findVenue = async (slug) =>
    (await db.query('SELECT * FROM venues WHERE slug = $1', [String(slug)])).rows[0];
  const findOperator = async (venueId) =>
    (await db.query('SELECT * FROM staff_operators WHERE venue_id = $1', [venueId])).rows[0];

  const sign = (operator, expires) =>
    createHmac('sha256', secret).update(`${operator.id}.${expires}.${operator.pin_hash}`).digest('hex');

  async function isStaff(venue, cookieHeader) {
    const [expires, signature] = (readCookies(cookieHeader)[`staff_${venue.slug}`] ?? '').split('.');
    if (!signature || !(Number(expires) > Date.now())) return false;
    return safeEqual(signature, sign(await findOperator(venue.id), expires));
  }

  const setCookie = (req, res, name, value, maxAge) =>
    res.cookie(name, value, { httpOnly: true, sameSite: 'lax', secure: req.secure, maxAge });

  // ---- Live sync: after every change, each connected screen gets its own view ----

  let syncChain = Promise.resolve(); // one at a time, so an old state never overwrites a new one
  function sync(venueId) {
    syncChain = syncChain.then(async () => {
      const sockets = await io.in(venueId).fetchSockets();
      if (!sockets.length) return;
      const snap = await queue.snapshot(venueId);
      for (const s of sockets) {
        s.emit('state', s.data.staff ? staffView(snap) : customerView(snap, s.data.ticketId));
      }
    }).catch((err) => console.error('Sync failed:', err));
    return syncChain;
  }

  io.on('connection', async (socket) => {
    try {
      const { slug, role } = socket.handshake.auth;
      const { cookie } = socket.handshake.headers;
      const venue = await findVenue(slug);
      if (!venue) return socket.emit('missing');
      if (role === 'staff' && !(await isStaff(venue, cookie))) return socket.emit('login');
      socket.data = { staff: role === 'staff', ticketId: readCookies(cookie)[`ticket_${venue.slug}`] };
      socket.join(venue.id);
      sync(venue.id);
    } catch (err) {
      console.error('Connection failed:', err);
      socket.disconnect();
    }
  });

  // Keeps minutes, opening hours and the daily reset current on idle screens.
  const ticker = setInterval(() => {
    for (const room of io.sockets.adapter.rooms.keys()) {
      if (!io.sockets.sockets.has(room)) sync(room);
    }
  }, 30_000);
  server.on('close', () => clearInterval(ticker));

  // ---- Venue setup ----

  app.post('/api/venues', async (req, res) => {
    const details = validateVenue(req.body);
    const pin = String(req.body.pin ?? '');
    if (!/^\d{4,8}$/.test(pin)) throw new QueueError('The staff PIN must be 4 to 8 digits.', 400);

    let timezone = String(req.body.timezone || 'UTC');
    try { new Intl.DateTimeFormat('en', { timeZone: timezone }); } catch { timezone = 'UTC'; }

    const base = details[0].toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
    const slug = `${base || 'venue'}-${randomBytes(3).toString('hex')}`;
    const id = randomUUID();
    await db.transaction(async (tx) => {
      await tx.query(
        `INSERT INTO venues (id, slug, name, avg_service_mins, opens_at, closes_at, timezone)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`, [id, slug, ...details, timezone]);
      await tx.query('INSERT INTO staff_operators (id, venue_id, pin_hash) VALUES ($1, $2, $3)',
        [randomUUID(), id, hashPin(pin)]);
    });
    res.status(201).json({ slug });
  });

  const venueApi = express.Router({ mergeParams: true });
  app.use('/api/v/:slug', async (req, res, next) => {
    req.venue = await findVenue(req.params.slug);
    if (!req.venue) throw new QueueError('No queue found at this address.', 404);
    next();
  }, venueApi);

  // The address customers scan. A phone can't open "localhost", so use this computer's network address.
  function joinUrl(req) {
    const host = req.get('host');
    const lan = /^(localhost|127\.0\.0\.1)(:|$)/.test(host) && lanAddress();
    const origin = publicUrl || `${req.protocol}://${lan ? host.replace(/^[^:]+/, lan) : host}`;
    return `${origin.replace(/\/$/, '')}/q/${req.venue.slug}`;
  }

  venueApi.get('/poster', (req, res) => res.json({ name: req.venue.name, url: joinUrl(req) }));
  venueApi.get('/qr.svg', async (req, res) => {
    res.type('svg').send(await QRCode.toString(joinUrl(req), { type: 'svg', margin: 2, errorCorrectionLevel: 'M' }));
  });

  // ---- Customer ----

  venueApi.post('/join', async (req, res) => {
    const name = `ticket_${req.venue.slug}`;
    const id = await queue.join(req.venue.id, readCookies(req.headers.cookie)[name]);
    setCookie(req, res, name, id, DAY_MS);
    sync(req.venue.id);
    res.json({ ok: true });
  });

  venueApi.post('/cancel', async (req, res) => {
    await queue.cancel(req.venue.id, readCookies(req.headers.cookie)[`ticket_${req.venue.slug}`]);
    sync(req.venue.id);
    res.json({ ok: true });
  });

  // ---- Staff ----

  const failures = new Map(); // "venue ip" -> { count, until }
  venueApi.post('/login', async (req, res) => {
    const key = `${req.venue.id} ${req.ip}`;
    const failed = failures.get(key);
    if (failed?.until <= Date.now()) failures.delete(key);
    else if (failed?.count >= 5) throw new QueueError('Too many wrong PINs. Wait a minute and try again.', 429);

    const operator = await findOperator(req.venue.id);
    const [salt] = operator.pin_hash.split(':');
    if (!safeEqual(hashPin(String(req.body?.pin ?? ''), salt), operator.pin_hash)) {
      failures.set(key, { count: (failures.get(key)?.count ?? 0) + 1, until: Date.now() + 60_000 });
      throw new QueueError('Wrong PIN. Check it and try again.', 401);
    }
    failures.delete(key);
    const expires = String(Date.now() + SHIFT_MS);
    setCookie(req, res, `staff_${req.venue.slug}`, `${expires}.${sign(operator, expires)}`, SHIFT_MS);
    res.json({ ok: true });
  });

  venueApi.post('/logout', (req, res) => {
    res.clearCookie(`staff_${req.venue.slug}`);
    res.json({ ok: true });
  });

  const actions = {
    'call-next': queue.callNext,
    arrive: queue.arrive,
    complete: queue.complete,
    'no-show': queue.noShow,
    pause: (id) => queue.setPaused(id, true),
    resume: (id) => queue.setPaused(id, false),
    settings: (id, body) => db.query(
      'UPDATE venues SET name = $2, avg_service_mins = $3, opens_at = $4, closes_at = $5 WHERE id = $1',
      [id, ...validateVenue(body)]),
  };
  venueApi.post('/staff/:action', async (req, res) => {
    if (!(await isStaff(req.venue, req.headers.cookie))) throw new QueueError('Enter your PIN again.', 401);
    if (!Object.hasOwn(actions, req.params.action)) throw new QueueError('Unknown action.', 404);
    await actions[req.params.action](req.venue.id, req.body);
    sync(req.venue.id);
    res.json({ ok: true });
  });

  // ---- Pages ----

  const page = (file) => (req, res) => res.sendFile(file, { root: publicDir });
  app.get('/q/:slug', page('customer.html'));
  app.get('/staff/:slug', page('staff.html'));
  app.get('/poster/:slug', page('poster.html'));

  app.use((err, req, res, next) => {
    const status = err.status ?? 500;
    if (status >= 500) console.error(err);
    res.status(status).json({ error: status >= 500 ? 'Something went wrong. Try again.' : err.message });
  });

  return { server, io, sync };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { DATABASE_URL, SESSION_SECRET, PUBLIC_URL, PORT = 3000, GRACE_MINUTES = 5 } = process.env;
  const db = await openDb({ url: DATABASE_URL, dataDir: fileURLToPath(new URL('./data', import.meta.url)) });
  const { server } = await createApp({
    db, secret: SESSION_SECRET, publicUrl: PUBLIC_URL, graceMinutes: Number(GRACE_MINUTES),
  });
  server.listen(PORT, () => {
    console.log(`QueueEase is running at http://localhost:${PORT}`);
    if (!DATABASE_URL) console.log('Using the built-in database in ./data (set DATABASE_URL to use a PostgreSQL server).');
  });
}
