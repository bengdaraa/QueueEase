import { $, slug, post, run, countdown } from '/common.js';

const api = `/api/v/${slug}`;
const socket = io({ auth: { slug, role: 'staff' } });
const buttons = Object.fromEntries([...document.querySelectorAll('[data-action]')].map((b) => [b.dataset.action, b]));
let state;

$('poster').href = `/poster/${slug}`;

function showLogin() {
  $('dash').hidden = true;
  $('login').hidden = false;
  $('pin').focus();
}

// Only the step that makes sense right now can be tapped.
function setButtons(graceOver = state.current?.graceMs === 0) {
  const step = state.current?.status;
  buttons['call-next'].disabled = !!step || !state.waiting.length;
  buttons.arrive.disabled = step !== 'called';
  buttons.complete.disabled = step !== 'serving';
  buttons['no-show'].disabled = step !== 'called' || !graceOver;
}

function render() {
  const { venue, current, waiting, completed } = state;
  const called = current?.status === 'called';
  document.title = `${venue.name}: staff dashboard`;
  $('venue').textContent = venue.name;
  $('pause').textContent = state.paused ? 'Resume queue' : 'Pause queue';
  $('banner').hidden = !state.paused && state.isOpen;
  $('banner').textContent = state.paused
    ? 'Queue paused. New customers can’t take a ticket. People already in line keep their place.'
    : `Outside opening hours (${venue.opensAt} to ${venue.closesAt}). New customers can’t take a ticket.`;

  $('now').classList.toggle('called', called);
  $('nowTitle').textContent = !current ? 'At the counter' : called ? 'Calling number' : 'Now serving';
  $('nowNumber').hidden = !current;
  $('nowNumber').textContent = current?.seq ?? '';
  $('nowEmpty').hidden = !!current;
  $('nowEmpty').textContent = waiting.length ? `Number ${waiting[0].seq} is next` : 'Nobody is waiting';

  $('grace').hidden = !called;
  countdown(called ? current.graceMs : null, (secs, text) => {
    $('grace').textContent = secs ? `${text} left to arrive` : 'Time is up. You can skip this number.';
    if (!secs) setButtons(true);
  });
  setButtons();

  $('waitingTitle').textContent = `${waiting.length} waiting`;
  $('waiting').replaceChildren(...waiting.map((t) => {
    const li = document.createElement('li');
    const number = document.createElement('strong');
    number.textContent = t.seq;
    li.append(number, t.waitedMins ? `${t.waitedMins} min` : 'Just joined');
    return li;
  }));
  $('doneTitle').textContent = `${completed.length} completed today`;
  $('done').textContent = completed.slice(-12).reverse().join(', ');
  $('totals').textContent = `${state.noShows} no-show, ${state.cancelled} cancelled. `
    + `Average service ${state.avgMins < 1 ? 'under 1' : Math.round(state.avgMins)} min.`;
}

function fillSettings() {
  for (const [name, value] of Object.entries(state.venue)) $('settings').elements[name].value = value;
}

socket.on('state', (next) => {
  const first = !state;
  state = next;
  $('login').hidden = true;
  $('dash').hidden = false;
  if (first) fillSettings();
  render();
});
socket.on('login', showLogin);
socket.on('missing', () => { $('error').textContent = 'No venue found at this address. Check the link.'; });
socket.on('connect', () => { $('offline').hidden = true; });
socket.on('disconnect', (reason) => { $('offline').hidden = reason === 'io client disconnect'; });
socket.on('connect_error', () => { $('offline').hidden = false; });

async function act(action, body) {
  try {
    await post(`${api}/staff/${action}`, body);
  } catch (err) {
    if (err.status === 401) showLogin();
    throw err;
  }
}

// These buttons are switched on and off by render(), so run() must not re-enable them.
for (const [action, button] of Object.entries(buttons)) {
  button.onclick = async () => {
    await run(button, () => act(action));
    setButtons();
  };
}
$('pause').onclick = (e) => run(e.target, () => act(state.paused ? 'resume' : 'pause'));
$('logout').onclick = (e) => run(e.target, async () => { await post(`${api}/logout`); location.reload(); });
$('settings').onsubmit = (e) => {
  e.preventDefault();
  $('saved').textContent = '';
  run(e.submitter, async () => {
    await act('settings', Object.fromEntries(new FormData(e.target)));
    $('saved').textContent = 'Settings saved.';
  });
};
$('loginForm').onsubmit = (e) => {
  e.preventDefault();
  run(e.submitter, async () => {
    const pin = $('pin').value;
    $('pin').value = '';
    await post(`${api}/login`, { pin });
    socket.disconnect().connect();
  });
};
