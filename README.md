# QueueEase

A virtual queue for walk-in businesses. Customers scan a QR code, get a number on
their phone, and wait wherever they like. Staff run the line from one screen.

## Run it

You need [Node.js](https://nodejs.org) 20 or newer.

    npm install
    npm start

Open http://localhost:3000 and create a venue. You land on the staff dashboard.

**Try it with a phone:** connect the phone to the same Wi-Fi, click **QR code** on the
dashboard and scan it. If the page doesn't open, allow Node.js through the computer's
firewall. If the address under the QR code is wrong, set `PUBLIC_URL` (below).

**Try it without a phone:** open the address under the QR code in a private window.

## Pages

| Address | Who | What |
|---|---|---|
| `/` | Owner | Create a venue |
| `/staff/<venue>` | Staff | Dashboard, opened with the PIN |
| `/poster/<venue>` | Staff | QR code to print or download |
| `/q/<venue>` | Customer | Take a ticket and follow it live |

## Settings

All optional, set as environment variables.

| Variable | Default | Purpose |
|---|---|---|
| `DATABASE_URL` | built-in database in `./data` | PostgreSQL server to use |
| `GRACE_MINUTES` | `5` | Time to arrive after being called. Use `0.5` for a demo |
| `PUBLIC_URL` | detected | Address used in the QR code |
| `SESSION_SECRET` | random | Keeps staff logged in across restarts |
| `PORT` | `3000` | |

In PowerShell: `$env:GRACE_MINUTES = "0.5"; npm start`

The built-in database is PGlite, which is PostgreSQL running inside Node. It uses the same
SQL and schema as a PostgreSQL server.

## Files

| File | Contents |
|---|---|
| `queue.js` | All queue rules: tickets, wait estimate, grace period, daily reset |
| `server.js` | REST API, live updates (Socket.IO), staff login, QR code |
| `db.js`, `schema.sql` | Database connection and tables |
| `public/` | The pages, in plain HTML, CSS and JavaScript |
| `test/` | Tests, named after the test cases in the report |

## Test

    npm test

## Deploy to Render

Push this folder to GitHub, then in Render choose **New > Blueprint** and select the
repository. `render.yaml` sets up the web service and the database.
