// The page's entry point (printer.html): the frame, config.json, the Printer screen, and — when config.json names one —
// the minute poll of the power figure from Prometheus.

import { DESIGN, POLL_SECONDS, STALE_AFTER, ACCENT, POWER } from './printer.js';
import { loadConfig, resolveConfig, MOCK_SOURCE } from './config.js';
import { Prometheus, readPower } from './prom.js';
import { startPoller, MAX_BACKOFF } from './kiosk.js';
import { bootPage, watchEmbed } from './boot.js';
import { powerStale } from './printer-logic.js';
import { createPrinter } from './printer-screen.js';

const page = bootPage({ design: DESIGN, accent: ACCENT });
const { params, root, caps } = page;
// `?mock=1`: a print at 42 % with no camera, every optional feature on; `&printer=<state>` another of printer-mock.js's
const cfg = resolveConfig(await loadConfig(params, location.href), params, location.href);
const printer = createPrinter(root, cfg, params);
const link = { lastOk: 0, failures: 0 };

page.start({ tick: printer.tick, inspect: { printer, cfg, link } });
// the camera and the overlay run only while the page is shown: not hidden, and not put in standby by a
// parent frame (boot.js watchEmbed)
let awake = true;
const shown = () => printer.setShown(awake && document.visibilityState !== 'hidden');
document.addEventListener('visibilitychange', shown);
watchEmbed(root, params, (on) => { awake = on; shown(); });
shown();

if (cfg.power) {
  const prom = cfg.power.prometheus === MOCK_SOURCE
    ? new (await import('./printer-mock.js')).MockPrometheus(cfg.power) : new Prometheus(cfg.power.prometheus);
  let last = null; // the last reading Prometheus answered
  startPoller({
    link, seconds: POLL_SECONDS, maxBackoff: MAX_BACKOFF,
    async run() {
      const reading = await readPower(prom, cfg.power);
      if (reading.ok) last = reading;
      return reading.ok;
    },
    after(now) {
      const stale = powerStale(last, now, link.lastOk, POWER.staleAfter);
      printer.setPower({ value: stale ? null : last.value, stale, trend: stale ? [] : last.trend });
      caps.setLink(link, STALE_AFTER);
      printer.render();
    },
  });
}
