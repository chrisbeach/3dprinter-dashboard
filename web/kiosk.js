// Wall-display plumbing: the fixed design space scaled to the window, the daily reload, and the poll loop.

/** Scale #dashboard's fixed design space to fit the window (letterboxed); `.scale` tracks the current factor. */
export function fitDesign(root, design, onResize = () => {}) {
  const fit = { scale: 1 };
  const apply = () => {
    fit.scale = Math.min(window.innerWidth / design.w, window.innerHeight / design.h);
    root.style.transform = `scale(${fit.scale})`;
    root.style.left = `${(window.innerWidth - design.w * fit.scale) / 2}px`;
    root.style.top = `${(window.innerHeight - design.h * fit.scale) / 2}px`;
  };
  apply();
  window.addEventListener('resize', () => { apply(); onResize(); });
  return fit;
}

/** Reload the page at `hour`:00 local every day (a long-running tab starts clean). */
export function reloadDaily(hour) {
  const d = new Date();
  d.setHours(hour, 0, 0, 0);
  if (d <= new Date()) d.setDate(d.getDate() + 1);
  setTimeout(() => location.reload(), d - new Date());
}

export const MAX_BACKOFF = 300; // s: however long a source has been away, the page asks again at least this often

/** A poll loop: `run(now)` resolves true when the source answered (link.lastOk = now, failures reset) and false — or
 *  throws — when it didn't (failures++). The next run comes `seconds`·2^failures later, capped at `maxBackoff`;
 *  `after(now)` runs after every attempt, success or not. `link` is the page's {lastOk, failures}, shared with whatever
 *  judges staleness. → {stop()}: no further run (one in flight finishes without its `after`). */
export function startPoller({ link, seconds, maxBackoff, run, after = () => {} }) {
  let timer = null, stopped = false;
  const loop = async () => {
    const now = Date.now() / 1000;
    try {
      if (await run(now)) { link.lastOk = now; link.failures = 0; } else link.failures++;
    } catch (err) { link.failures++; console.warn('poll failed', err); }
    if (stopped) return;
    try { after(Date.now() / 1000); } catch (err) { console.warn('render failed', err); }
    timer = setTimeout(loop, Math.min(seconds * 2 ** link.failures, maxBackoff) * 1000);
  };
  loop();
  return { stop() { stopped = true; clearTimeout(timer); } };
}

/** The link ({lastOk}) is live: its source answered within `staleAfter` seconds. */
export const linkLive = (link, now, staleAfter) => link.lastOk > 0 && now - link.lastOk < staleAfter;
