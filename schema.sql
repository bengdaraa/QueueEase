CREATE TABLE IF NOT EXISTS venues (
  id               uuid PRIMARY KEY,
  slug             text NOT NULL UNIQUE,
  name             text NOT NULL,
  avg_service_mins int  NOT NULL CHECK (avg_service_mins BETWEEN 1 AND 240),
  opens_at         text NOT NULL,              -- 'HH:MM', venue local time
  closes_at        text NOT NULL,
  timezone         text NOT NULL,
  paused           boolean NOT NULL DEFAULT false
);

CREATE TABLE IF NOT EXISTS staff_operators (
  id       uuid PRIMARY KEY,
  venue_id uuid NOT NULL REFERENCES venues(id) ON DELETE CASCADE,
  pin_hash text NOT NULL,
  role     text NOT NULL DEFAULT 'admin' CHECK (role IN ('admin', 'staff'))
);

CREATE TABLE IF NOT EXISTS queue_tickets (
  id          uuid PRIMARY KEY,
  venue_id    uuid NOT NULL REFERENCES venues(id) ON DELETE CASCADE,
  day         text NOT NULL,                   -- operating day, 'YYYY-MM-DD'
  seq         int  NOT NULL,
  status      text NOT NULL DEFAULT 'waiting'
              CHECK (status IN ('waiting', 'called', 'serving', 'done', 'no_show', 'cancelled')),
  joined_at   timestamptz NOT NULL,
  grace_ends  timestamptz,
  arrived_at  timestamptz,
  finished_at timestamptz,
  UNIQUE (venue_id, day, seq)                  -- numbers restart each day, never repeat within one
);

CREATE TABLE IF NOT EXISTS service_durations_log (
  ticket_id uuid PRIMARY KEY REFERENCES queue_tickets(id) ON DELETE CASCADE,
  venue_id  uuid NOT NULL REFERENCES venues(id) ON DELETE CASCADE,
  minutes   float8 NOT NULL,
  logged_at timestamptz NOT NULL
);
