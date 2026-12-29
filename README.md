# QueueEase

**QueueEase** is a lightweight, real-time virtual queue management system designed for walk-in businesses such as clinics, cafés, service desks, and retail shops. Customers simply scan a QR code to receive a digital ticket on their phone and wait comfortably anywhere, while staff manage the entire queue from a single, easy-to-use dashboard.

---

## Key Features

- **Zero-App Customer Experience:** Customers scan a QR code and track their ticket live in any mobile browser—no downloads or accounts required.
- **Real-Time Updates:** Powered by Socket.IO, ticket calls, queue positions, and wait estimates update instantaneously across all devices.
- **Single-Screen Staff Dashboard:** Call the next ticket, manage grace periods, and monitor waiting customers from a clean, PIN-protected interface.
- **Smart Grace Period & Daily Reset:** Automatically handles no-shows after a configurable grace period and resets queue numbering daily.
- **Built-In Printable Poster:** Generate a ready-to-print or downloadable QR code poster directly from the dashboard.
- **Zero-Config Database:** Ships with **PGlite** (PostgreSQL running inside Node.js) for instant local setup, while seamlessly supporting external PostgreSQL servers for production.

---

## How It Works

1. **Owner Setup:** Create a new venue on the home page (`/`) and set a staff PIN.
2. **Share the QR Code:** Open the printable poster (`/poster/<venue>`) from the dashboard and display it at your entrance.
3. **Customer Check-In:** Customers scan the QR code to open `/q/<venue>`, take a ticket number, and watch their live status.
4. **Call & Serve:** Staff log into `/staff/<venue>` using the PIN to call customers one by one. When a ticket is called, the customer's screen turns yellow to immediately grab their attention.

---

## Getting Started

### Prerequisites
- [Node.js](https://nodejs.org) **20** or newer

### Installation & Local Run

1. Install dependencies:
   ```bash
   npm install