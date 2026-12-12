// The page's frame: the power-on sequence, the caps (date, clock, LINK LOST) and the bootstrap around them.
//
// The power-on sequence plays once as the page loads: the elbow strikes, the bar runs out, the leg drops in, a scan
// beam paints the view and the title and panel swoop in, each hinged on the edge nearest the screen's edge.
// dashboard.css does all the animating off the `booting` class, which the page's HTML already carries so nothing paints
// half-lit; every animation ends fully visible, so a script failure can't leave the frame dark. This tells each
// swooping piece where it sits on the screen and drops the class once the sequence is over.

import { fitDesign, reloadDaily, linkLive } from './kiosk.js';

const PANELS = '#printer';
const SWOOPERS = ':is(#stop-title, [data-boot="panel"])';
const DURATION_MS = 3700; // longer than the last animation in dashboard.css ends
const LOOP_GAP_MS = 2500;
const HINGE = 0.15; // a piece whose centre is within ±15 % of the screen's middle swings about its own centre

/** Tell each swooping piece where it sits on the screen (`--sx`/`--sy`, −1..1 left→right / top→bottom, of its centre
 *  within #dashboard) and which edge to hinge on (`--ox`/`--oy`). A piece that isn't laid out counts as central. */
function placeSwoopers(root) {
  const R = root.getBoundingClientRect();
  if (!R.width || !R.height) return;
  for (const e of root.querySelectorAll(SWOOPERS)) {
    const r = e.getBoundingClientRect();
    const sx = r.width ? ((r.left + r.right) / 2 - R.left) / R.width * 2 - 1 : 0;
    const sy = r.height ? ((r.top + r.bottom) / 2 - R.top) / R.height * 2 - 1 : 0;
    e.style.setProperty('--sx', sx.toFixed(3));
    e.style.setProperty('--sy', sy.toFixed(3));
    e.style.setProperty('--ox', sx > HINGE ? 'right' : sx < -HINGE ? 'left' : 'center');
    e.style.setProperty('--oy', sy > HINGE ? 'bottom' : sy < -HINGE ? 'top' : 'center');
  }
}

/** Run the sequence on #dashboard. `?boot=0` skips it; `?boot=loop` replays it (for tuning). */
export function powerOn(root, params) {
  const mode = params.get('boot');
  if (mode === '0') { root.classList.remove('booting'); return; }
  const panels = [...root.querySelectorAll(PANELS)];
  panels.forEach((p, i) => { p.dataset.boot = 'panel'; p.style.setProperty('--i', i); });
  const run = () => {
    root.classList.remove('booting');
    placeSwoopers(root);
    void root.offsetWidth; // restart the animations
    root.classList.add('booting');
    clearTimeout(root._bootTimer);
    root._bootTimer = setTimeout(() => {
      root.classList.remove('booting');
      if (mode === 'loop') root._bootTimer = setTimeout(run, LOOP_GAP_MS);
    }, DURATION_MS);
  };
  run();
}

/** A message from the page's parent frame → 'standby' | 'wake' | null. The embedding API: a wall-screen wrapper that
 *  puts several pages side by side can darken this one with `postMessage({ dashboard: 'standby' }, '*')` and bring it back,
 *  replaying the power-on sequence, with `{ dashboard: 'wake' }`. */
export const embedCommand = (data) => (data && (data.dashboard === 'standby' || data.dashboard === 'wake') ? data.dashboard : null);

/** Follow the parent frame's standby / wake (embedCommand): standby puts #dashboard in `.standby` (dark) and calls
 *  onChange(false); wake clears it, replays the power-on and calls onChange(true). Messages from any other window are
 *  ignored; a page that is not framed never hears one. */
export function watchEmbed(root, params, onChange = () => {}) {
  if (window.parent === window) return;
  addEventListener('message', (e) => {
    if (e.source !== window.parent) return;
    const cmd = embedCommand(e.data);
    if (cmd === 'standby' && !root.classList.contains('standby')) {
      clearTimeout(root._bootTimer);
      root.classList.remove('booting');
      root.classList.add('standby');
      onChange(false);
    } else if (cmd === 'wake' && root.classList.contains('standby')) {
      root.classList.remove('standby');
      powerOn(root, params);
      onChange(true);
    }
  });
}

/** Seconds → the cap's compact age: 45s · 12m · 5.2h. */
export function ageText(s) {
  if (s < 90) return `${Math.round(s)}s`;
  if (s < 5400) return `${Math.round(s / 60)}m`;
  return `${(s / 3600).toFixed(1)}h`;
}

/** The top bar's end blocks: the date, then the clock in the end cap (or LINK LOST). */
export function createCaps(root) {
  const clock = root.querySelector('#clock');
  const date = root.querySelector('#date');
  const linkSeg = root.querySelector('#link');
  const timeFmt = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const dateFmt = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric' });
  let lastClock = '', linkDown = false;
  return {
    /** link: {lastOk: epoch s of the last good poll (0 = never)}; down after `staleAfter` seconds. */
    setLink(link, staleAfter) {
      const now = Date.now() / 1000;
      const ok = linkLive(link, now, staleAfter);
      linkDown = !ok; // the cap shows the outage instead of the clock: a live clock would mask it
      linkSeg.classList.toggle('down', !ok);
      if (linkDown) clock.textContent = link.lastOk > 0 ? `LINK LOST ${ageText(now - link.lastOk)}` : 'NO LINK';
    },
    tickClock(now) {
      const s = timeFmt.format(now);
      if (s === lastClock) return;
      lastClock = s;
      if (!linkDown) clock.textContent = s;
      date.textContent = dateFmt.format(now).toUpperCase().replace(/,/g, '');
    },
  };
}

/**
 * The page's frame, before its content is built: the URL's params, #dashboard fitted to `design`, its accent (`?accent=
 * %23rrggbb` overrides `accent`), and the caps. start(), once everything is built: the power-on sequence, the clock —
 * and `tick()` — every 250 ms, the 04:00 reload, and `inspect` as window.__dashboard (DevTools, and tools/shot.py's ready
 * check).
 */
export function bootPage({ design, accent }) {
  const params = new URLSearchParams(location.search);
  const root = document.getElementById('dashboard');
  const page = { params, root, accent: params.get('accent') ?? accent };
  root.style.setProperty('--accent', page.accent);
  root.style.setProperty('--group', 'var(--accent)');
  fitDesign(root, design);
  page.caps = createCaps(root);
  page.start = ({ tick = () => {}, inspect = {} } = {}) => {
    powerOn(root, params);
    const clock = () => { page.caps.tickClock(new Date()); tick(); };
    setInterval(clock, 250);
    clock();
    reloadDaily(4);
    window.__dashboard = inspect;
    return inspect;
  };
  return page;
}
