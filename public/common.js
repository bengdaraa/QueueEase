export const $ = (id) => document.getElementById(id);
export const slug = location.pathname.split('/')[2];

export async function post(path, body = {}) {
  let res;
  try {
    res = await fetch(path, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
  } catch {
    throw new Error('No connection. Check your internet and try again.');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error ?? 'Something went wrong. Try again.'), { status: res.status });
  return data;
}

// Runs an action from a button: blocks double taps and shows any error.
export async function run(button, action) {
  $('error').textContent = '';
  button.disabled = true;
  try { await action(); } catch (err) { $('error').textContent = err.message; }
  button.disabled = false;
}

// Counts down from the server's remaining time, so a wrong phone clock doesn't matter.
let timer;
export function countdown(ms, onTick) {
  clearInterval(timer);
  if (ms === null) return;
  const end = performance.now() + ms;
  const tick = () => {
    const secs = Math.max(0, Math.ceil((end - performance.now()) / 1000));
    onTick(secs, `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`);
    if (!secs) clearInterval(timer);
  };
  timer = setInterval(tick, 250);
  tick();
}
