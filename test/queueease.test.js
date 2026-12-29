// One test per test case in section 12 of the report (TC-12 is a visual check).
// Runs on the built-in database, or on a server if TEST_DATABASE_URL is set.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { io as connect } from 'socket.io-client';
import { createApp } from '../server.js';
import { openDb } from '../db.js';
import { venueClock } from '../queue.js';

const MIN = 60_000;
let clock = Date.parse('2026-03-02T10:00:00Z');
let app, db, base;
const clients = [];

before(async () => {
  db = await openDb({ url: process.env.TEST_DATABASE_URL });
  app = await createApp({ db, now: () => new Date(clock) });
  await new Promise((resolve) => app.server.listen(0, resolve));
  base = `http://localhost:${app.server.address().port}`;
});
after(async () => {
  clients.forEach((c) => c.close());
  await new Promise((resolve) => app.io.close(resolve));
  await db.close();
});

// A browser: keeps cookies and remembers the latest state pushed to it.
function browser(slug, role = 'customer') {
  const jar = new Map();
  const cookie = () => [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
  let socket;
  const b = {
    state: null,
    updates: 0,
    async post(path, body = {}) {
      const res = await fetch(`${base}/api/v/${slug}/${path}`, {
        method: 'POST', body: JSON.stringify(body),
        headers: { 'Content-Type': 'application/json', cookie: cookie() },
      });
      for (const c of res.headers.getSetCookie()) {
        const [, k, v] = c.match(/^([^=]+)=([^;]*)/);
        jar.set(k, v);
      }
      return { status: res.status, ...(await res.json()) };
    },
    open() { // also what a page refresh does
      socket?.close();
      b.state = null;
      socket = connect(base, { auth: { slug, role }, extraHeaders: { cookie: cookie() }, forceNew: true });
      clients.push(socket);
      socket.on('state', (s) => { b.state = s; b.updates++; });
      socket.on('login', () => { b.state = 'login'; });
      return b.until((s) => s);
    },
    async until(check) {
      for (let i = 0; i < 200; i++) {
        if (b.state && check(b.state)) return b.state;
        await new Promise((r) => setTimeout(r, 10));
      }
      assert.fail(`State never arrived. Last: ${JSON.stringify(b.state)}`);
    },
    async join() {
      const res = await b.post('join');
      assert.equal(res.status, 200, res.error);
      return b.open();
    },
  };
  return b;
}

async function newVenue(extra = {}) {
  const res = await fetch(`${base}/api/venues`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: 'Test Barber', avgServiceMins: 10, opensAt: '09:00', closesAt: '21:00', timezone: 'UTC', pin: '4321', ...extra,
    }),
  });
  assert.equal(res.status, 201);
  const { slug } = await res.json();
  const staff = browser(slug, 'staff');
  assert.equal((await staff.post('login', { pin: '4321' })).status, 200);
  await staff.open();
  return { slug, staff };
}

test('TC-01 scanning gives sequential tickets, fast and without login', async () => {
  const { slug } = await newVenue();
  const started = Date.now();
  assert.equal((await fetch(`${base}/q/${slug}`)).status, 200);
  assert.equal((await browser(slug).join()).ticket.seq, 1);
  assert.ok(Date.now() - started < 10_000);
  assert.equal((await browser(slug).join()).ticket.seq, 2);
  const qr = await fetch(`${base}/api/v/${slug}/qr.svg`);
  assert.match(qr.headers.get('content-type'), /svg/);
});

test('TC-01 simultaneous scans never share a number', async () => {
  const { slug } = await newVenue();
  const people = Array.from({ length: 20 }, () => browser(slug));
  const states = await Promise.all(people.map((p) => p.join()));
  assert.deepEqual(states.map((s) => s.ticket.seq).sort((a, b) => a - b), Array.from({ length: 20 }, (_, i) => i + 1));
});

test('TC-02 a refresh keeps the same ticket', async () => {
  const { slug } = await newVenue();
  const a = browser(slug);
  await a.join();
  assert.deepEqual((await a.open()).ticket, { seq: 1, status: 'waiting', graceMs: null });
  await a.join(); // tapping again does not create a second ticket
  assert.equal(a.state.ticket.seq, 1);
});

test('TC-03 other phones update by themselves', async () => {
  const { slug, staff } = await newVenue();
  const [a, b] = [browser(slug), browser(slug)];
  await a.join();
  assert.deepEqual((await b.join()).wait, { min: 8, max: 12 });
  await staff.post('staff/call-next');
  assert.equal((await b.until((s) => s.nowServing === 1)).ahead, 1);
  await staff.post('staff/arrive');
  await staff.post('staff/complete');
  assert.deepEqual((await b.until((s) => s.ahead === 0)).wait, { min: 0, max: 0 });
});

test('TC-04 + TC-07 Call next alerts the customer and starts 5 minutes', async () => {
  const { slug, staff } = await newVenue();
  const a = browser(slug);
  await a.join();
  await staff.post('staff/call-next');
  assert.equal((await a.until((s) => s.ticket.status === 'called')).ticket.graceMs, 5 * MIN);
  assert.equal((await staff.until((s) => s.current)).current.seq, 1);
  assert.equal((await staff.post('staff/call-next')).status, 409); // a double tap can't skip anyone
});

test('TC-05 cancelling moves everyone else up', async () => {
  const { slug } = await newVenue();
  const [a, b] = [browser(slug), browser(slug)];
  await a.join();
  await b.join();
  await a.post('cancel');
  assert.equal((await b.until((s) => s.ahead === 0)).ticket.seq, 2);
  await a.until((s) => s.ticket.status === 'cancelled');
  assert.equal((await a.join()).ticket.seq, 3); // numbers are not reused
});

test('TC-06 the PIN protects the dashboard', async () => {
  const { slug } = await newVenue();
  const s = browser(slug, 'staff');
  assert.equal((await s.post('staff/call-next')).status, 401);
  assert.equal(await s.open(), 'login');
  assert.equal((await s.post('login', { pin: '0000' })).status, 401);
  assert.equal((await s.post('login', { pin: '4321' })).status, 200);
  assert.equal((await s.open()).venue.name, 'Test Barber');
  for (let i = 0; i < 5; i++) await s.post('login', { pin: '1111' });
  assert.equal((await s.post('login', { pin: '4321' })).status, 429);
});

test("TC-06 one venue's staff can't control another", async () => {
  const [one, two] = [await newVenue(), await newVenue()];
  const res = await one.staff.post(`../${two.slug}/staff/pause`);
  assert.equal(res.status, 401);
});

test('TC-08 a no-show can be skipped only after the timer', async () => {
  const { slug, staff } = await newVenue();
  const a = browser(slug);
  await a.join();
  await staff.post('staff/call-next');
  assert.equal((await staff.post('staff/no-show')).status, 409);
  clock += 5 * MIN;
  assert.equal((await staff.post('staff/no-show')).status, 200);
  await a.until((s) => s.ticket.status === 'no_show');
  assert.equal((await staff.until((s) => s.noShows === 1)).current, null);
});

test('TC-09 completed services feed the rolling average', async () => {
  const { slug, staff } = await newVenue();
  for (const minutes of [4, 5, 6]) {
    await browser(slug).join();
    await staff.post('staff/call-next');
    assert.equal((await staff.post('staff/complete')).status, 409); // must arrive first
    await staff.post('staff/arrive');
    clock += minutes * MIN;
    await staff.post('staff/complete');
  }
  const s = await staff.until((x) => x.completed.length === 3);
  assert.equal(s.avgMins, 5); // was 10, the venue default
});

test('TC-10 pausing blocks new tickets and says so', async () => {
  const { slug, staff } = await newVenue();
  const a = browser(slug);
  await a.join();
  await staff.post('staff/pause');
  const b = browser(slug);
  assert.equal((await b.open()).intake, 'paused');
  assert.equal((await b.post('join')).status, 409);
  assert.equal((await a.until((s) => s.intake === 'paused')).ticket.status, 'waiting');
  await staff.post('staff/resume');
  assert.equal((await b.join()).ticket.seq, 2);
});

test('TC-11 numbering restarts at 1 on a new day', async () => {
  const { slug, staff } = await newVenue();
  const a = browser(slug);
  await a.join();
  await browser(slug).join();
  clock += 24 * 60 * MIN;
  assert.equal((await a.open()).ticket, null);
  assert.equal((await staff.open()).waiting.length, 0);
  assert.equal((await a.join()).ticket.seq, 1);
});

test('opening hours, including past midnight', () => {
  const at = (iso, opens_at, closes_at) =>
    venueClock({ opens_at, closes_at, timezone: 'Africa/Tripoli' }, new Date(iso)); // UTC+2
  assert.deepEqual(at('2026-03-02T06:59:00Z', '09:00', '21:00'), { day: '2026-03-02', isOpen: false });
  assert.deepEqual(at('2026-03-02T07:00:00Z', '09:00', '21:00'), { day: '2026-03-02', isOpen: true });
  assert.deepEqual(at('2026-03-02T23:30:00Z', '18:00', '02:00'), { day: '2026-03-02', isOpen: true });
  assert.deepEqual(at('2026-03-03T00:00:00Z', '18:00', '02:00'), { day: '2026-03-03', isOpen: false });
});

test('customers cannot join when closed, and bad setup is refused', async () => {
  const { slug } = await newVenue({ opensAt: '01:00', closesAt: '02:00' });
  assert.equal((await browser(slug).post('join')).status, 409);
  const res = await fetch(`${base}/api/venues`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'x', pin: '1' }),
  });
  assert.equal(res.status, 400);
});
