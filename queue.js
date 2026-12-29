// The queue engine: every rule about tickets lives here.
import { randomUUID } from 'node:crypto';

const ACTIVE = ['called', 'serving'];
const ROLLING_WINDOW = 10; // average the last 10 services...
const MIN_SAMPLES = 3;     // ...once there are at least 3, else use the venue default

export class QueueError extends Error {
  constructor(message, status = 409) {
    super(message);
    this.status = status;
  }
}

// Local date and time at the venue. A venue open past midnight (18:00-02:00)
// stays on the same operating day until it closes.
export function venueClock(venue, now) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: venue.timezone, hourCycle: 'h23',
      year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
    }).formatToParts(now).map((p) => [p.type, p.value]),
  );
  let day = `${parts.year}-${parts.month}-${parts.day}`;
  const time = `${parts.hour}:${parts.minute}`;
  const { opens_at: open, closes_at: close } = venue;
  const overnight = open > close;

  if (overnight && time < close) {
    const previous = new Date(`${day}T00:00:00Z`);
    previous.setUTCDate(previous.getUTCDate() - 1);
    day = previous.toISOString().slice(0, 10);
  }
  const isOpen = open === close
    || (overnight ? time >= open || time < close : time >= open && time < close);
  return { day, isOpen };
}

export function createQueue(db, { graceMinutes = 5, now = () => new Date() } = {}) {
  // Locks the venue row, so changes to one queue happen strictly one at a time.
  const change = (venueId, fn) => db.transaction(async (tx) => {
    const { rows: [venue] } = await tx.query('SELECT * FROM venues WHERE id = $1 FOR UPDATE', [venueId]);
    const at = now();
    const { day, isOpen } = venueClock(venue, at);
    const { rows: tickets } = await tx.query(
      'SELECT * FROM queue_tickets WHERE venue_id = $1 AND day = $2 ORDER BY seq', [venueId, day]);
    const active = tickets.find((t) => ACTIVE.includes(t.status));
    return fn({ tx, venue, tickets, active, day, isOpen, at });
  });

  return {
    join: (venueId, existingId) => change(venueId, async ({ tx, venue, tickets, day, isOpen, at }) => {
      const mine = tickets.find((t) => t.id === existingId);
      if (mine && ['waiting', ...ACTIVE].includes(mine.status)) return mine.id;
      if (venue.paused) throw new QueueError('The queue is paused. Try again in a few minutes.');
      if (!isOpen) throw new QueueError(`Closed right now. Open ${venue.opens_at} to ${venue.closes_at}.`);

      const id = randomUUID();
      const seq = (tickets.at(-1)?.seq ?? 0) + 1;
      await tx.query(
        'INSERT INTO queue_tickets (id, venue_id, day, seq, joined_at) VALUES ($1, $2, $3, $4, $5)',
        [id, venueId, day, seq, at]);
      return id;
    }),

    cancel: (venueId, ticketId) => change(venueId, async ({ tx, tickets, at }) => {
      const mine = tickets.find((t) => t.id === ticketId);
      if (!mine || !['waiting', 'called'].includes(mine.status)) {
        throw new QueueError('This ticket can no longer be cancelled.');
      }
      await tx.query("UPDATE queue_tickets SET status = 'cancelled', finished_at = $2 WHERE id = $1", [mine.id, at]);
    }),

    callNext: (venueId) => change(venueId, async ({ tx, tickets, active, at }) => {
      if (active) throw new QueueError(`Finish number ${active.seq} first.`);
      const next = tickets.find((t) => t.status === 'waiting');
      if (!next) throw new QueueError('Nobody is waiting.');
      await tx.query("UPDATE queue_tickets SET status = 'called', grace_ends = $2 WHERE id = $1",
        [next.id, new Date(at.getTime() + graceMinutes * 60_000)]);
    }),

    arrive: (venueId) => change(venueId, async ({ tx, active, at }) => {
      if (active?.status !== 'called') throw new QueueError('No called ticket to mark as arrived.');
      await tx.query("UPDATE queue_tickets SET status = 'serving', arrived_at = $2 WHERE id = $1", [active.id, at]);
    }),

    complete: (venueId) => change(venueId, async ({ tx, active, at }) => {
      if (active?.status !== 'serving') throw new QueueError('Mark the customer as arrived first.');
      await tx.query("UPDATE queue_tickets SET status = 'done', finished_at = $2 WHERE id = $1", [active.id, at]);
      await tx.query(
        'INSERT INTO service_durations_log (ticket_id, venue_id, minutes, logged_at) VALUES ($1, $2, $3, $4)',
        [active.id, venueId, (at - active.arrived_at) / 60_000, at]);
    }),

    noShow: (venueId) => change(venueId, async ({ tx, active, at }) => {
      if (active?.status !== 'called') throw new QueueError('No called ticket to skip.');
      if (at < active.grace_ends) throw new QueueError('Wait for the countdown to finish before skipping.');
      await tx.query("UPDATE queue_tickets SET status = 'no_show', finished_at = $2 WHERE id = $1", [active.id, at]);
    }),

    setPaused: (venueId, paused) =>
      db.query('UPDATE venues SET paused = $2 WHERE id = $1', [venueId, paused]),

    // Everything the screens need, read once per update.
    async snapshot(venueId) {
      const { rows: [venue] } = await db.query('SELECT * FROM venues WHERE id = $1', [venueId]);
      const at = now();
      const { day, isOpen } = venueClock(venue, at);
      const { rows: tickets } = await db.query(
        'SELECT * FROM queue_tickets WHERE venue_id = $1 AND day = $2 ORDER BY seq', [venueId, day]);
      const { rows: recent } = await db.query(
        'SELECT minutes FROM service_durations_log WHERE venue_id = $1 ORDER BY logged_at DESC LIMIT $2',
        [venueId, ROLLING_WINDOW]);
      const avgMins = recent.length >= MIN_SAMPLES
        ? recent.reduce((sum, r) => sum + r.minutes, 0) / recent.length
        : venue.avg_service_mins;
      return { venue, isOpen, tickets, avgMins, at, active: tickets.find((t) => ACTIVE.includes(t.status)) };
    },
  };
}

const graceMsLeft = (ticket, at) =>
  ticket?.status === 'called' ? Math.max(0, ticket.grace_ends - at) : null;

export function customerView({ venue, isOpen, tickets, avgMins, at, active }, ticketId) {
  const waiting = tickets.filter((t) => t.status === 'waiting');
  const mine = tickets.find((t) => t.id === ticketId);
  const ahead = (mine ? waiting.filter((t) => t.seq < mine.seq).length : waiting.length) + (active ? 1 : 0);
  return {
    venue: { name: venue.name, opensAt: venue.opens_at, closesAt: venue.closes_at },
    intake: venue.paused ? 'paused' : isOpen ? 'open' : 'closed',
    nowServing: active?.seq ?? null,
    ahead,
    // A range, not a promise: 20% either side of the average.
    wait: { min: Math.floor(ahead * avgMins * 0.8), max: Math.ceil(ahead * avgMins * 1.2) },
    ticket: mine ? { seq: mine.seq, status: mine.status, graceMs: graceMsLeft(mine, at) } : null,
  };
}

export function staffView({ venue, isOpen, tickets, avgMins, at, active }) {
  const count = (status) => tickets.filter((t) => t.status === status).length;
  return {
    venue: {
      name: venue.name, avgServiceMins: venue.avg_service_mins,
      opensAt: venue.opens_at, closesAt: venue.closes_at,
    },
    paused: venue.paused,
    isOpen,
    avgMins,
    current: active ? { seq: active.seq, status: active.status, graceMs: graceMsLeft(active, at) } : null,
    waiting: tickets.filter((t) => t.status === 'waiting')
      .map((t) => ({ seq: t.seq, waitedMins: Math.max(0, Math.floor((at - t.joined_at) / 60_000)) })),
    completed: tickets.filter((t) => t.status === 'done').map((t) => t.seq),
    noShows: count('no_show'),
    cancelled: count('cancelled'),
  };
}
