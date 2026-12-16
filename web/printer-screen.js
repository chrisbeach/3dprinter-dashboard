// The Printer screen (settings in printer.js, view in printer-logic.js): the chamber camera live on the left, the
// heaters, fans and (when configured) the power draw along its foot — or down its side while it shows a tall job
// (syncOverlay) — and any fault the printer raises captioned across the
// foot of the picture in Bambu's own words (drawFaults); on the right the job — its state, progress, layer, time left
// and when it ends — and the AMS's spools, each the job uses saying whether it will last (printer-logic.js spoolForecast). While a job prints, and once it has printed, the title says so (PRINTING /
// PRINTED) and the state's block gives its room to the settings the job was sliced with (`setup`), which come with the
// plan. The progress bar is a heat map of the job's layers when the plan service knows the job (printer.js PLAN,
// HEAT), the plain pill otherwise.
// The camera's player exists only while the page is shown and the printer is heard from: go2rtc pulls the camera
// only while someone is watching.

import * as CFG from './printer.js';
import { MOCK_SOURCE } from './config.js';
import { printerView, settingsChips, machineChips, feedLive, historySeries, heatBar } from './printer-logic.js';
import { cameraPose, plateDrop, isTall, pictureView, wallMesh, dimensions } from './printer-camera.js';
import { KioskStream } from './stream.js';
import { sparkPoints, pointsAttr, areaAttr } from './spark.js';

const { FEED, PLAN, HEAT, FAULTS, TEMPS, POWER, FAN_COLOUR, ACCENT, OVERLAY, CAMERA } = CFG;
const WHOLE = { zoom: 1, x: 0, y: 0 }; // the picture as the camera sends it
const SVG = 'http://www.w3.org/2000/svg';
const TREND_BOX = { w: 200, h: 60, y0: 58, y1: 4 };
const whole = new Intl.NumberFormat('en-GB', { maximumFractionDigits: 0 });

class PrinterStream extends KioskStream {}
customElements.define('printer-stream', PrinterStream);

/** A new `tag` element of class `cls`, appended to `parent`. */
function el(tag, cls, parent) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  parent.appendChild(e);
  return e;
}

/** el() for SVG. */
function svgEl(tag, cls, parent) {
  const e = document.createElementNS(SVG, tag);
  if (cls) e.setAttribute('class', cls);
  parent.appendChild(e);
  return e;
}

/** A gauge: label, a lead figure with its tag, any minor figures, a unit line and its trend. */
function gauge(parent, cls, label, color, { minors = [], trend = false, tag = '' } = {}) {
  const g = el('div', `gauge ${cls}`, parent);
  g.style.setProperty('--c', color);
  el('div', 'label', g).textContent = label;
  const figs = el('div', 'figs', g);
  const fig = (minor, t) => {
    const f = el('div', `fig${minor ? ' minor' : ''}`, figs);
    const value = el('span', 'value', f);
    el('span', 'tag', f).textContent = t;
    return value;
  };
  const value = fig(false, tag);
  const minorValues = minors.map((t) => fig(true, t));
  const unit = el('div', 'unit', g);
  let line = null, area = null;
  if (trend) {
    const svg = svgEl('svg', 'trend', g);
    svg.setAttribute('viewBox', `0 0 ${TREND_BOX.w} ${TREND_BOX.h}`);
    svg.setAttribute('preserveAspectRatio', 'none');
    area = svgEl('polygon', '', svg);
    line = svgEl('polyline', '', svg);
  }
  return { g, value, minorValues, unit, line, area };
}

/** A ruled heading over a group of chips: its label, and a name and note after it (SLICED AS <preset>). */
function section(parent, label) {
  const head = el('div', 'section', parent);
  el('span', 'label', head).textContent = label;
  return { box: parent, name: el('span', 'name', head), note: el('span', 'note', head), chips: el('div', 'chips', parent) };
}

/** Fill a chip row from printer-logic.js's list ({value, small, level?}), only when it has changed. */
function drawChips(holder, list) {
  const key = JSON.stringify(list);
  if (holder.dataset.key === key) return;
  holder.dataset.key = key;
  holder.replaceChildren(...list.map((c) => {
    const chip = document.createElement('span');
    chip.className = 'chip';
    if (c.level) chip.dataset.level = c.level;
    chip.append(c.value);
    if (c.small) el('small', '', chip).textContent = c.small;
    return chip;
  }));
}

function readout(parent, cls, label) {
  const r = el('div', `readout ${cls}`, parent);
  const labelEl = el('div', 'label', r);
  labelEl.textContent = label;
  return { r, label: labelEl, value: el('div', 'value', r), note: el('div', 'note', r) };
}

/** The screen in #dashboard. cfg: config.js resolveConfig's; params: the page's address (dev aids: `?printer=`,
 *  `?printerlayer=`, `?printerstill=` under the mock). */
export function createPrinter(root, cfg, params) {
  const stopTitle = root.querySelector('#stop-title'); // PRINTER in the page's HTML; render() names it by the job's state
  const panel = el('div', '', root.querySelector('#view'));
  panel.id = 'printer';
  const leg = el('div', '', root);
  leg.id = 'vbar-printer';
  for (const seg of CFG.legFor(cfg.power)) {
    const s = el('span', 'vseg', leg);
    s.style.background = seg.color;
    s.style.flex = seg.flex;
    el('span', 'vlabel', s).textContent = seg.label;
  }

  // ---- left: the camera, the gauges over its foot or its side
  const cam = el('div', 'cam', panel);
  const picture = el('div', 'cam-picture', cam); // the player, zoomed in on the job and moved down while its walls reach above the plate (syncOverlay)
  picture.style.transition = `transform ${OVERLAY.shiftSeconds}s linear`;
  const edge = el('div', 'cam-edge', cam); // fades the picture's top edge out while it is moved down
  edge.style.transition = `transform ${OVERLAY.shiftSeconds}s linear`;
  const dims = svgEl('svg', 'dims', cam); // the job's size, as dimension lines over its walls (drawDims)
  let dimsKey = '';
  const camStatus = el('div', 'cam-status', cam);
  el('div', 'cam-label', cam).textContent = 'CHAMBER CAMERA';
  const camFaults = el('div', 'cam-faults', cam); // the printer's faults in Bambu's words, across the foot of the picture
  let faultsDrawn = '';
  const gauges = el('div', 'gauges', panel);
  const heaters = Object.fromEntries(TEMPS.map((t) => [t.id, gauge(gauges, t.id, t.label, t.color, { trend: true, tag: '°C' })]));
  const fans = gauge(gauges, 'fans', 'FANS', FAN_COLOUR, { tag: '% PART', minors: ['% AUX'], trend: true });
  const power = cfg.power ? gauge(gauges, 'power', cfg.power.label, POWER.color, { tag: 'W', trend: true }) : null;
  if (power) power.unit.textContent = cfg.power.unit;
  gauges.classList.toggle('no-power', !power);

  // ---- right: the job and the AMS
  const side = el('div', 'side', panel);
  const status = readout(side, 'status', 'STATUS');
  const job = readout(side, 'job', 'JOB');
  const progress = el('div', 'progress', side);
  const figures = el('div', 'figures', progress); // the percentage, and the job's countdown to its right
  const percent = el('div', 'percent', figures);
  const percentValue = el('span', 'value', percent);
  el('span', 'sign', percent).textContent = '%';
  const times = el('div', 'times', figures);
  const bar = el('div', 'bar-track', progress);
  const fill = el('div', 'bar-fill', bar);
  const heatSvg = svgEl('svg', 'heat', bar); // the bar as a heat map of the job's layers, over the plain fill (drawHeat)
  const layer = readout(side, 'layer', 'LAYER'); // up beside the title, in the room the title leaves (printer.css)
  const remaining = readout(times, 'remaining', 'REMAINING');
  const finish = readout(times, 'finish', 'FINISH');
  const setup = section(el('div', 'setup', side), 'SLICED AS'); // the job's settings, while it prints (printer-logic.js settingsChips)
  // the printer's name and model, then its speed, nozzle and worst fault (machineChips)
  const machine = section(el('div', 'machine', side), 'PRINTER');
  const ams = el('div', 'ams', side);
  const amsTitle = el('div', 'label', ams);
  const amsTrays = el('div', 'trays', ams);

  // ---- the feed: the service's events, or the mock's
  const feed = { state: null, heardAt: null, history: null, plan: null, settings: null };
  const state = { power: { value: null, stale: true }, shown: false, player: null, drawnLive: null };
  const mock = cfg.mock;
  // the job's plan: `key` the job it was last asked for ('' none), `settled` once that question has its final answer
  const plan = { key: '', askedAt: -Infinity, asking: false, settled: false };
  const planUrl = cfg.plan === MOCK_SOURCE ? null : cfg.plan; // MOCK_SOURCE: the mock feed carries its own plan
  const heat = { plan: null, w: 0, h: 0, veil: null, done: null, ahead: null, now: null }; // the heat map as drawn
  // the job's walls over the camera: `key` the job they were last asked for, `toolpath` the plan service's answer (null
  // none), `tall` whether that job is a tall one (isTall), `view` printer-overlay.js's; the picture's view (printer-camera.js pictureView) eases from `from` to `to`
  // starting at `since` (ms)
  const overlay = { key: '', askedAt: -Infinity, asking: false, settled: false, toolpath: null, walls: null, tall: false, view: null,
    loading: false, drop: { from: null, to: null, since: 0 }, from: WHOLE, to: WHOLE, since: 0 };
  const pose = cameraPose(CAMERA);
  const videoUrl = cfg.video;
  const nowS = () => Date.now() / 1000;
  if (mock) {
    import('./printer-mock.js').then(({ mockPrinter }) => {
      const refresh = () => {
        const { plan: mockPlan, settings: mockSettings, ...rest } = mockPrinter(params.get('printer') ?? 'printing', nowS());
        if (params.has('printerlayer') && rest.state) rest.state.job.layer = Number(params.get('printerlayer')); // a still's layer (printerstill)
        Object.assign(feed, rest, cfg.plan === MOCK_SOURCE ? { plan: mockPlan, settings: mockSettings } : {}, { heardAt: nowS() });
        render();
      };
      refresh();
      setInterval(refresh, 5000);
    });
  } else {
    const source = new EventSource(cfg.feed); // reconnects by itself
    source.addEventListener('state', (e) => { feed.state = JSON.parse(e.data); feed.heardAt = nowS(); if (state.shown) render(); });
    source.addEventListener('history', (e) => { feed.history = JSON.parse(e.data); if (state.shown) render(); });
  }

  document.fonts?.ready.then(() => { heat.plan = null; if (state.shown) render(); }); // the numbers are fitted by their width in Antonio

  // `?mock&printerstill=<image or .webm/.mp4 clip>`: a frame, or a looping clip, of the camera in the player's place, to
  // check the walls against (printer.js CAMERA) and for the README's pictures (tools/screenshots.sh)
  const still = mock && params.get('printerstill');
  if (still) {
    const clip = /\.(webm|mp4)$/i.test(new URL(still, location.href).pathname);
    Object.assign(el(clip ? 'video' : 'img', 'still', picture), clip ? { src: still, muted: true, loop: true, autoplay: true, playsInline: true } : { src: still });
  }

  // the picture drawn sharp over the player (printer-picture.js), unless `?printersharp=0` or the browser has no WebGL 2:
  // then the player's own picture, scaled by its CSS transform, is what shows
  let sharp = null;
  if (params.get('printersharp') !== '0') {
    import('./printer-picture.js').then(({ createPicture }) => {
      sharp = createPicture(cam, picture, CAMERA, () => viewAt(performance.now()), () => state.player?.video ?? picture.querySelector('.still'));
      if (!sharp) console.warn('printer picture: no WebGL 2, the player scales the picture');
      sharp?.setActive(state.shown);
    }).catch((err) => console.warn('printer picture failed', err));
  }

  function setPlayer(on) {
    if (on && !state.player && videoUrl) {
      state.player = document.createElement('printer-stream');
      picture.prepend(state.player);
      state.player.src = videoUrl;
    } else if (!on && state.player) {
      state.player.remove();
      state.player = null;
    }
  }
  /** The picture is up: the player's video has frames and is running. */
  const playing = () => { const v = state.player?.video; return !!v && v.readyState >= 2 && !v.paused; };

  /** A gauge's trend: samples [[t, v]] on the scale lo…hi; fewer than two draw nothing. */
  function drawTrend(g, pts, lo, hi) {
    if (pts.length < 2) { g.line.setAttribute('points', ''); g.area.setAttribute('points', ''); return; }
    const xy = sparkPoints(pts, { t0: pts[0][0], t1: pts.at(-1)[0], lo, hi }, TREND_BOX);
    g.line.setAttribute('points', pointsAttr(xy));
    g.area.setAttribute('points', areaAttr(xy, TREND_BOX.h));
  }

  /** Bring feed.plan and feed.settings to the job the view asks for (`want` {job, printing} | null): asked of the
   *  plan service when the job changes, and again every PLAN.retrySeconds while a printing job has neither. What is
   *  shown is dropped the moment it is not this job's — another name, or the same name printing afresh — and kept only
   *  across a job's end. */
  function syncPlan(want, now) {
    if (!planUrl) return;
    const key = want ? `${want.printing ? 1 : 0}|${want.job}` : '';
    if (key !== plan.key) {
      if (!want || want.printing || feed.plan?.job !== want.job) feed.plan = null;
      if (!want || want.printing || feed.settings?.job !== want.job) feed.settings = null;
      Object.assign(plan, { key, askedAt: -Infinity, settled: false });
    }
    if (!key || plan.settled || plan.asking || now - plan.askedAt < PLAN.retrySeconds) return;
    plan.asking = true;
    plan.askedAt = now;
    const url = new URL(planUrl, location.href);
    url.searchParams.set('job', want.job);
    url.searchParams.set('printing', want.printing ? 1 : 0);
    fetch(url, { signal: AbortSignal.timeout(PLAN.timeoutSeconds * 1000), cache: 'no-store' })
      .then((r) => { if (!r.ok) throw new Error(`plan ${r.status}`); return r.json(); })
      .then((answer) => {
        if (plan.key !== key || answer.job !== want.job) return; // the printer moved on while this was asked
        feed.plan = answer.plan ? { job: want.job, ...answer.plan } : null;
        feed.settings = answer.settings ? { job: want.job, ...answer.settings } : null;
        plan.settled = !!(answer.plan || answer.settings) || !want.printing; // neither yet for a job still printing: its record may follow
      })
      .catch((err) => console.warn('printer plan failed', err)) // the plan service is down or out of reach: asked again later
      .finally(() => { plan.asking = false; if (state.shown) render(); });
  }

  const measure = (text) => { heat.probe.textContent = text; return heat.probe.getComputedTextLength(); };

  /** The heat map for a plan, built once per plan and bar size: the layers in their colours, the rules between them,
   *  a veil over what is still to come, the numbers twice (dark on what is done, pale on what is to come) and the
   *  line at now — drawHeat moves the veil, the numbers' clips and the line as the job goes. */
  function buildHeat(p, w, h) {
    heatSvg.setAttribute('viewBox', `0 0 ${w} ${h}`);
    heatSvg.innerHTML = '<text class="num probe"></text>';
    heat.probe = heatSvg.firstChild;
    const b = heatBar(p, w, HEAT, measure);
    const rect = (x, y, width, height, attrs) => `<rect x="${x}" y="${y}" width="${width}" height="${height}" ${attrs}/>`;
    const nums = b.labels.map((l) => `<text class="num" x="${l.x}" y="${h / 2 + (l.raised ? -1 : 1)}">${l.text}</text>`).join('')
      + (b.prep.label ? `<text class="num" x="${b.prep.x1 / 2}" y="${h / 2 + 1}">PREP</text>` : '');
    heatSvg.innerHTML = `<defs><clipPath id="heat-done"><rect y="0" height="${h}"/></clipPath><clipPath id="heat-ahead"><rect y="0" height="${h}"/></clipPath></defs>`
      + `<g class="spans">${rect(0, 0, w, h, `fill="${HEAT.prep}"`)}${b.spans.map((s) => rect(s.x0, 0, s.x1 - s.x0, h, `fill="${s.colour}"`)).join('')}</g>`
      + `<g class="rules">${b.rules.map((r) => rect(r.x - 0.5, r.tall ? 0 : h - 8, 1, r.tall ? h : 8, '')).join('')}</g>`
      + `<rect class="veil" y="0" height="${h}" fill="${HEAT.track}" opacity="${1 - HEAT.ahead}"/>`
      + `<g class="nums done" clip-path="url(#heat-done)">${nums}</g><g class="nums ahead" clip-path="url(#heat-ahead)">${nums}</g>`
      + `<g class="outs"></g>`
      + `<g class="now"><rect class="edge" y="0" width="7" height="${h}"/><rect class="line" y="0" width="3" height="${h}"/></g>`;
    Object.assign(heat, { plan: p, w, h, veil: heatSvg.querySelector('.veil'), done: heatSvg.querySelector('#heat-done rect'),
      ahead: heatSvg.querySelector('#heat-ahead rect'), now: heatSvg.querySelector('.now'), outs: heatSvg.querySelector('.outs'), outsKey: '' });
  }

  /** The bar: the heat map of the job's layers (job.bar {plan, along, done, outs}) with a line at now and a red one
   *  where each spool that runs out does (outs: 0…1 along the bar), or the plain pill. */
  function drawHeat(b) {
    const w = bar.clientWidth, h = bar.clientHeight;
    const on = !!b && w > 0 && h > 0; // no size: the screen is not up — drawn when it next shows
    bar.classList.toggle('heat', on);
    if (!on) return;
    if (heat.plan !== b.plan || heat.w !== w || heat.h !== h) buildHeat(b.plan, w, h);
    const upto = Math.round((w * b.along) / HEAT.grid) * HEAT.grid;
    heat.veil.setAttribute('x', upto);
    heat.veil.setAttribute('width', w - upto);
    heat.done.setAttribute('width', upto);
    heat.ahead.setAttribute('x', upto);
    heat.ahead.setAttribute('width', w - upto);
    heat.now.setAttribute('transform', `translate(${upto - 1.5} 0)`);
    heat.now.classList.toggle('none', b.done);
    const outs = b.outs.map((o) => Math.round((w * o) / HEAT.grid) * HEAT.grid), key = outs.join();
    if (key !== heat.outsKey) {
      heat.outsKey = key;
      // the bar past the first of them tinted: the job will not get there on what is loaded
      heat.outs.innerHTML = (outs.length ? `<rect class="past" x="${Math.min(...outs)}" y="0" width="${w - Math.min(...outs)}" height="${h}"/>` : '')
        + outs.map((x) => `<rect class="edge" x="${x - 3.5}" y="0" width="7" height="${h}"/><rect class="line" x="${x - 1.5}" y="0" width="3" height="${h}"/>`).join('');
    }
  }

  const setReadout = (ro, value, note = '') => { ro.value.textContent = value; ro.note.textContent = note; };

  /** The picture's view at `t` (ms): each of zoom, x and y eased linearly from `from` to `to` over OVERLAY.shiftSeconds,
   *  as the player's CSS transition runs its translate() and scale(), so the walls and the picture move as one. */
  const viewAt = (t) => {
    const k = Math.min(1, (t - overlay.since) / (OVERLAY.shiftSeconds * 1000)), { from, to } = overlay;
    return { zoom: from.zoom + (to.zoom - from.zoom) * k, x: from.x + (to.x - from.x) * k, y: from.y + (to.y - from.y) * k };
  };

  /** The plate's drop (mm) at `t` (ms): eased from `from` to `to` over OVERLAY.shiftSeconds, as the view is. */
  const dropAt = (t) => {
    const { from, to, since } = overlay.drop;
    return to == null ? 0 : from + (to - from) * Math.min(1, (t - since) / (OVERLAY.shiftSeconds * 1000));
  };

  /** The job's width, depth and height as dimension lines over the walls (printer-camera.js dimensions), placed as the
   *  walls are for the frame just drawn (`now` {drop, view}: the overlay's) — through the lens, then zoomed and moved
   *  with the picture, the figures upright and the size they are at any zoom. Redrawn only when something moved. */
  function drawDims(now) {
    const tp = overlay.toolpath, w = cam.clientWidth, h = cam.clientHeight;
    const W = CAMERA.size[0], H = (W * h) / w, { zoom, x, y } = now.view; // picture px across the box, as the overlay's
    const key = tp?.size && w ? [tp.job, now.drop.toFixed(2), zoom.toFixed(3), x.toFixed(1), y.toFixed(1), h].join('|') : '';
    if (key === dimsKey) return;
    dimsKey = key;
    if (!key) { dims.replaceChildren(); return; }
    dims.setAttribute('viewBox', `0 0 ${W} ${H.toFixed(1)}`);
    const at = ([u, v]) => `${(u * zoom + x).toFixed(1)},${(v * zoom + y).toFixed(1)}`;
    const lines = dimensions(CAMERA, pose, tp, now.drop, OVERLAY.dims);
    const strokes = lines.map((d) => `<polyline points="${d.line.map(at).join(' ')}"/>${d.ticks.map(([a, b]) => `<polyline points="${at(a)} ${at(b)}"/>`).join('')}`).join('');
    dims.innerHTML = `<g class="halo">${strokes}</g><g class="lines">${strokes}</g>`
      + lines.map((d) => `<g class="fig" transform="translate(${at(d.mid)})"><rect/><text>${d.mm.toFixed(1)}<tspan> MM</tspan></text></g>`).join('');
    for (const fig of dims.querySelectorAll('.fig')) { // each figure on a pill just wider than it
      const tw = fig.querySelector('text').getComputedTextLength(), ph = OVERLAY.dims.pill;
      Object.entries({ x: -(tw + ph) / 2, y: -ph / 2, width: tw + ph, height: ph, rx: ph / 2 }).forEach(([k, v]) => fig.firstChild.setAttribute(k, v.toFixed(1)));
    }
  }

  /** Ask the plan service for the walls of the job `want` ({job, printing} | null) as syncPlan asks for its plan: once per job,
   *  again every OVERLAY.retrySeconds while a printing job has none; dropped the moment they are not this job's. */
  function askToolpath(want, now) {
    if (!cfg.toolpath) return;
    const key = want ? `${want.printing ? 1 : 0}|${want.job}` : '';
    if (key !== overlay.key) {
      if (!want || want.printing || overlay.toolpath?.job !== want.job) { overlay.toolpath = null; overlay.walls = null; }
      Object.assign(overlay, { key, askedAt: -Infinity, settled: false });
    }
    if (!key || overlay.settled || overlay.asking || now - overlay.askedAt < OVERLAY.retrySeconds) return;
    overlay.asking = true;
    overlay.askedAt = now;
    const answer = cfg.toolpath === MOCK_SOURCE ? import('./printer-mock.js').then(({ mockToolpath }) => ({ job: want.job, toolpath: mockToolpath(params.get('printer')) }))
      : (() => {
        const url = new URL(cfg.toolpath, location.href);
        url.searchParams.set('job', want.job);
        url.searchParams.set('printing', want.printing ? 1 : 0);
        return fetch(url, { signal: AbortSignal.timeout(OVERLAY.timeoutSeconds * 1000), cache: 'no-store' })
          .then((r) => { if (!r.ok) throw new Error(`toolpath ${r.status}`); return r.json(); });
      })();
    answer.then((a) => {
      if (overlay.key !== key || (!mock && a.job !== want.job)) return; // the printer moved on while this was asked (a mock takes any)
      overlay.toolpath = a.toolpath ? { job: want.job, ...a.toolpath } : null;
      overlay.walls = overlay.toolpath ? wallMesh(overlay.toolpath) : null;
      overlay.tall = !!overlay.toolpath && isTall(CAMERA, pose, overlay.toolpath, OVERLAY.dims);
      overlay.settled = !!a.toolpath || !want.printing;
    })
      .catch((err) => console.warn('printer toolpath failed', err)) // the plan service is down or out of reach: asked again later
      .finally(() => { overlay.asking = false; if (state.shown) render(); });
  }

  /** The part of the camera's box that nothing covers, [x0, y0, x1, y1] in picture px, as laid out now: right of the
   *  gauges while they are down its side (panel.tall), and down to the first line of what is written across its foot —
   *  a fault's caption, or the gauges. */
  function clearArea() {
    const px = CAMERA.size[0] / cam.clientWidth, tall = panel.classList.contains('tall');
    const firstLine = (box) => box.offsetTop + parseFloat(getComputedStyle(box).paddingTop); // below its shade
    const foot = cam.classList.contains('faulted') ? firstLine(camFaults) : tall ? cam.clientHeight : firstLine(gauges);
    return [tall ? gauges.offsetWidth : 0, 0, cam.clientWidth, foot].map((v) => v * px);
  }

  /** The walls over the picture (v.overlay {layer} while the job prints its layers): the plate's drop at that layer,
   *  the picture zoomed in on the job and moved down to make room for what is to come, and the shimmer running;
   *  otherwise none, the picture whole and back in place. */
  function syncOverlay(v, now) {
    askToolpath(v.planFor, now);
    const tp = overlay.toolpath, drop = v.overlay && tp?.job === v.planFor?.job ? plateDrop(tp, v.overlay.layer, v.overlay.off) : null;
    const on = drop != null && !!overlay.walls && state.shown && v.live;
    panel.classList.toggle('tall', on && overlay.tall); // the gauges down the side: before clearArea() measures what they leave
    const want = on ? pictureView(CAMERA, pose, tp, drop, OVERLAY, clearArea()) : WHOLE;
    const to = { zoom: Math.round(want.zoom * 100) / 100, x: Math.round(want.x), y: Math.round(want.y) };
    if (to.zoom !== overlay.to.zoom || to.x !== overlay.to.x || to.y !== overlay.to.y) {
      const t = performance.now(), px = cam.clientWidth / CAMERA.size[0]; // the picture fills the cam box's width
      Object.assign(overlay, { from: viewAt(t), to, since: t });
      // a transform, so the compositor scales the camera's own frame: no pixels lost to a smaller copy on the way
      picture.style.transform = `translate(${(to.x * px).toFixed(1)}px, ${(to.y * px).toFixed(1)}px) scale(${to.zoom})`;
      edge.style.transform = `translateY(${(to.y * px).toFixed(1)}px)`;
      edge.classList.toggle('shown', to.y > 0);
    }
    cam.classList.toggle('overlaid', on);
    if (on && drop !== overlay.drop.to) { // eased as the picture is: the end g-code lowers the plate tens of mm at once
      const t = performance.now();
      overlay.drop = { from: overlay.drop.to == null ? drop : dropAt(t), to: drop, since: t };
    } else if (!on) overlay.drop = { from: null, to: null, since: 0 }; // the next job starts where it is
    if (on && overlay.view?.walls !== overlay.walls && !overlay.loading) {
      overlay.loading = true;
      (async () => {
        overlay.view ??= await (await import('./printer-overlay.js')).createOverlay(cam, CAMERA, pose, OVERLAY,
          () => { const t = performance.now(), d = dropAt(t); return { drop: d, now: Math.min(d, overlay.toolpath?.bounds[5] ?? d), view: viewAt(t) }; },
          drawDims);
        overlay.view.set(overlay.walls, overlay.toolpath.bounds);
      })().catch((err) => console.warn('printer overlay failed', err)).finally(() => { overlay.loading = false; if (state.shown) render(); });
    }
    overlay.view?.setActive(on && overlay.view.walls === overlay.walls);
    if (!on && overlay.view?.walls) overlay.view.set(null);
  }

  /** The caption on the camera: each fault (printer-logic.js faultsView, worst first) as its severity and code over
   *  Bambu's words for it, at most FAULTS.shown of them and a count of the rest; none → no caption. Redrawn only when
   *  the faults change. */
  function drawFaults(list) {
    const key = JSON.stringify(list);
    if (key === faultsDrawn) return;
    faultsDrawn = key;
    cam.classList.toggle('faulted', list.length > 0);
    const rows = list.slice(0, FAULTS.shown).map((f) => {
      const row = document.createElement('div');
      row.className = 'fault';
      row.dataset.level = f.level;
      el('div', 'head', row).textContent = `${f.word} · ${f.code}`;
      el('div', 'text', row).textContent = f.text;
      return row;
    });
    const rest = list.length - rows.length;
    if (rest > 0) {
      const more = document.createElement('div');
      more.className = 'more';
      more.textContent = `+${rest} MORE ${rest === 1 ? 'FAULT' : 'FAULTS'} · ${list.slice(rows.length).map((f) => f.code).join(' · ')}`;
      rows.push(more);
    }
    camFaults.replaceChildren(...rows);
  }

  /** The right column fits the page: when its blocks run past its foot, the percentage is set smaller (.cramped). */
  function fitColumn() {
    side.classList.remove('cramped');
    if (side.scrollHeight > side.clientHeight + 1) side.classList.add('cramped');
  }

  function render() {
    const now = nowS();
    const v = printerView(feed, now, CFG);
    state.drawnLive = v.live;
    panel.classList.toggle('offline', !v.live);

    status.r.dataset.level = v.status.level;
    setReadout(status, v.status.word, v.status.note);
    panel.dataset.level = v.status.level;
    panel.classList.toggle('titled', v.titled); // the title is the state: the status block gives way to the settings
    root.classList.toggle('fault-pause', v.faultPause || !!v.alert); // stopped over a fault, or an alert: the elbow pulses yellow (printer.css)
    if (state.shown && stopTitle.textContent !== v.title) stopTitle.textContent = v.title;
    // the printer as it announces itself (a configured name wins), and its model
    machine.name.textContent = cfg.name ?? v.device?.name ?? '';
    machine.note.textContent = v.device?.model ? `BAMBU LAB ${v.device.model}` : '';
    if (v.settings) {
      setup.name.textContent = v.settings.process.value;
      setup.note.textContent = v.settings.process.note;
      const chips = settingsChips(v.settings);
      drawChips(setup.chips, chips);
      setup.box.classList.toggle('unknown', v.settings.process.value === '—' && chips.every((c) => c.value === '—'));
    }

    job.label.textContent = v.job?.kind ?? 'JOB';
    job.value.textContent = v.job?.name || '—';
    const pct = v.job?.percent;
    progress.classList.toggle('none', pct == null);
    percentValue.textContent = pct == null ? '0' : String(pct);
    fill.style.width = `${pct ?? 0}%`;
    syncPlan(v.planFor, now);
    drawHeat(v.job?.bar ?? null);
    setReadout(layer, v.job?.layer ?? '—', v.job?.stage || v.job?.pace || ''); // what the printer is doing within the job, over the layer's pace
    layer.note.classList.toggle('stage', !!v.job?.stage);
    [remaining, finish].forEach((ro, i) => { // the job's countdown, or once it is over the plate's cooling (printer-logic.js)
      const t = v.job?.times[i] ?? { label: ['REMAINING', 'FINISH'][i], value: '—' };
      ro.label.textContent = t.label;
      setReadout(ro, t.value);
    });
    // the worst fault's severity and its code (or how many there are); what each one means is on the camera
    drawChips(machine.chips, machineChips(v));
    // an alert from an external tool (the service's `alert`) leads the caption, as the worst fault would
    drawFaults(v.alert ? [{ level: 'alarm', word: 'ALERT', code: 'CHECK THE JOB', text: v.alert }, ...v.faults] : v.faults);

    for (const t of TEMPS) {
      const g = heaters[t.id], h = v.gauges?.[t.id];
      g.g.classList.toggle('stale', !h);
      g.g.classList.toggle('heating', !!h?.heating);
      g.value.textContent = h ? h.value : '—';
      g.unit.textContent = h ? h.note : '';
      drawTrend(g, h ? historySeries(feed.history, t.id) : [], t.lo, t.hi);
    }
    const f = v.fans;
    fans.g.classList.toggle('stale', !f || f.part == null);
    fans.value.textContent = f?.part != null ? whole.format(f.part) : '—';
    fans.minorValues[0].textContent = f?.aux != null ? whole.format(f.aux) : '—';
    fans.unit.textContent = f?.chamber != null ? `CHAMBER EXHAUST ${whole.format(f.chamber)}%` : '';
    drawTrend(fans, f ? historySeries(feed.history, 'part') : [], 0, 100);
    if (power) {
      power.g.classList.toggle('stale', state.power.stale);
      power.value.textContent = state.power.stale ? '—' : whole.format(state.power.value);
      const watts = state.power.trend ?? [];
      drawTrend(power, watts, 0, Math.max(POWER.trendMin, ...watts.map(([, w]) => w))); // its own peak at the top
    }

    amsTitle.textContent = `AMS${v.ams ? ` · ${v.ams.title}` : ''}`;
    amsTrays.replaceChildren(...(v.ams?.trays ?? []).map((t) => {
      const cell = document.createElement('div');
      cell.className = `tray${t.empty ? ' empty' : ''}${t.active ? ' active' : ''}`;
      if (t.level) cell.dataset.level = t.level; // its spool runs out before the job ends (alarm), or nearly (warn)
      if (t.colour) { cell.style.setProperty('--spool', t.colour); cell.style.setProperty('--ink', t.ink); }
      el('div', 'swatch', cell).textContent = t.label;
      el('div', 'name', cell).textContent = t.name;
      el('div', 'remain', cell).textContent = t.remain;
      return cell;
    }));

    fitColumn();
    syncOverlay(v, now);
    setPlayer(state.shown && v.live);
    camStatus.textContent = !v.live ? 'CAMERA OFFLINE' : still ? '' : !videoUrl ? 'NO CAMERA IN MOCK' : playing() ? '' : 'ACQUIRING SIGNAL';
  }

  return {
    /** The power figure: {value, stale, trend} (printer-app.js's poll; trend its last two hours, [[t, watts]]). */
    setPower(reading) { Object.assign(state.power, reading); },
    render,
    /** The page is shown (or hidden): the camera plays and the overlay shimmers only while it is. */
    setShown(on) { state.shown = on; sharp?.setActive(on); render(); },
    /** Every 250 ms (the page's clock): a feed gone silent turns the screen to NO LINK, and the camera's note follows the picture. */
    tick() {
      if (!state.shown) return;
      if (feedLive(feed, nowS(), FEED.staleSeconds) !== state.drawnLive) render();
      else if (state.player) camStatus.textContent = playing() ? '' : 'ACQUIRING SIGNAL';
    },
    feed, // DevTools / tests
    picture: () => sharp, // DevTools / tools: printer-picture.js's, or null
  };
}
