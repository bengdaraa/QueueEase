import { $, slug, post, run, countdown } from '/common.js';

const socket = io({ auth: { slug, role: 'customer' } });
let status = null; // status of my ticket on the last update

// ---- Sound. Browsers only allow it after a tap, so joining the queue switches it on. ----
let audio;
async function enableSound() {
  audio ??= new AudioContext();
  await audio.resume();
  $('sound').hidden = true;
}
const soundOn = () => audio?.state === 'running';

function chime() {
  navigator.vibrate?.([300, 150, 300, 150, 300]);
  if (!soundOn()) return;
  [659, 523, 659, 523].forEach((freq, i) => {
    const start = audio.currentTime + i * 0.45;
    const osc = new OscillatorNode(audio, { frequency: freq });
    const gain = new GainNode(audio, { gain: 0 });
    gain.gain.linearRampToValueAtTime(0.6, start + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.001, start + 0.8);
    osc.connect(gain).connect(audio.destination);
    osc.start(start);
    osc.stop(start + 0.8);
  });
}

// ---- Screen ----
function waitText({ min, max }) {
  if (max === 0) return 'No wait';
  if (max === 1) return 'About a minute';
  return min === max ? `${max} min` : `${Math.max(1, min)}–${max} min`;
}

const HINTS = {
  waiting: 'You can wait nearby. Keep this page open and it will alert you when it’s your turn.',
  serving: 'You’re being served.',
  done: 'All done. Thanks for visiting.',
  no_show: 'We called this number but nobody came to the counter. Take a new ticket if you still need one.',
  cancelled: 'You left the queue.',
};

socket.on('state', (s) => {
  const next = s.ticket?.status ?? null;
  const inLine = next === 'waiting';
  const called = next === 'called';
  const canJoin = !['waiting', 'called', 'serving'].includes(next);

  document.title = called ? 'Your turn!' : s.ticket ? `Number ${s.ticket.seq} at ${s.venue.name}` : s.venue.name;
  document.body.classList.toggle('called', called);
  $('venue').textContent = s.venue.name;

  $('join').hidden = !canJoin;
  $('joinButton').hidden = !canJoin || s.intake !== 'open';
  $('intake').textContent = {
    open: 'Take a ticket, then wait wherever you like.',
    paused: 'The queue is paused. New tickets will be back soon, and this page updates by itself.',
    closed: `Closed right now. Open ${s.venue.opensAt} to ${s.venue.closesAt}.`,
  }[s.intake];
  $('line').textContent = s.ahead;
  $('joinWait').textContent = waitText(s.wait);

  $('mine').hidden = canJoin;
  $('turn').hidden = !called;
  $('tear').hidden = $('facts').hidden = !inLine;
  $('leave').hidden = !(inLine || called);
  $('sound').hidden = !inLine || soundOn();
  $('hint').textContent = HINTS[next] ?? '';
  if (s.ticket) $('number').textContent = s.ticket.seq;
  $('ahead').textContent = s.ahead;
  $('serving').textContent = s.nowServing ?? 'Nobody yet';
  $('wait').textContent = waitText(s.wait);

  countdown(called ? s.ticket.graceMs : null, (secs, text) => { $('grace').textContent = `${text}.`; });
  if (called && status !== 'called') chime();
  status = next;
});

socket.on('missing', () => { $('venue').textContent = 'No queue found here. Scan the QR code again.'; });
socket.on('connect', () => { $('offline').hidden = true; });
socket.on('disconnect', (reason) => { $('offline').hidden = reason === 'io client disconnect'; });
socket.on('connect_error', () => { $('offline').hidden = false; });

$('joinButton').onclick = (e) => {
  enableSound();
  run(e.target, async () => {
    await post(`/api/v/${slug}/join`);
    socket.disconnect().connect(); // reconnect so the server sees the new ticket cookie
  });
};
$('sound').onclick = async () => { await enableSound(); chime(); };
$('leave').onclick = (e) => {
  if (confirm('Leave the queue? You will lose your place.')) run(e.target, () => post(`/api/v/${slug}/cancel`));
};
