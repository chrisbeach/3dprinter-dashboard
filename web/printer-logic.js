// The Printer screen's view: the service's `state` event and when it was heard →
// the words and figures on the screen. Pure (no DOM); tested by `node tools/test_printer.mjs`.

const TRAY_EXTERNAL = 254;
const TRAY_HT = 128; // an AMS HT's one slot is numbered as its unit, from 128 (the service's printer_state.HT_FIRST)
const NOZZLES = { HS: 'HARDENED STEEL', HH: 'HIGH FLOW', SS: 'STAINLESS STEEL', TC: 'TUNGSTEN CARBIDE' }; // nozzle_type's first two letters (HS01)

/** Black or pale text on a '#rrggbb' fill, whichever reads (relative luminance). */
export function inkOn(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.18 ? '#000' : '#f6e3c5';
}

/** The feed {state, heardAt} is live: a `state` event arrived within staleSeconds. */
export const feedLive = (feed, now, staleSeconds) => !!feed.state && feed.heardAt != null && now - feed.heardAt <= staleSeconds;

/** The power figure's last reading ({value, age}, or null for none) is too old to show: no value, an age over
 *  `staleAfter` (or unknown), or Prometheus not heard from for that long (`lastOk`, epoch s). */
export const powerStale = (reading, now, lastOk, staleAfter) =>
  !reading || reading.value == null || reading.age == null || reading.age > staleAfter || now - lastOk > staleAfter;

/** A job's file name as a title: no extension, underscores as spaces. */
export const jobName = (name) => (name ?? '').replace(/\.(gcode|3mf)(\.3mf)?$/i, '').replace(/[_]+/g, ' ').trim();

/** Minutes → 35 MIN · 1H 05M · 26H 10M. */
export function duration(minutes) {
  const m = Math.max(0, Math.round(minutes));
  return m < 60 ? `${m} MIN` : `${Math.floor(m / 60)}H ${String(m % 60).padStart(2, '0')}M`;
}

const DAYS = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
/** When a job with `minutes` left ends, on the wall clock: 16:42, or THU 02:15 when that is not today. */
export function finishAt(now, minutes) {
  const d = new Date((now + minutes * 60) * 1000), today = new Date(now * 1000);
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  return d.toDateString() === today.toDateString() ? hm : `${DAYS[d.getDay()]} ${hm}`;
}

const whole = (v) => String(Math.round(v));

// ---- the job's plan (printer.js PLAN): {first, starts, slowness}. `first` is the minutes the printer's countdown starts
// from; `starts[i]` when layer i + 1 starts, minutes from the job's start, with the job's end as the last entry — so
// layer n runs from starts[n − 1] to starts[n], and what comes before starts[0] is the printer getting ready;
// `slowness[i]` is layer i + 1's place on the heat map's scale, 0 (quick) … 1 (slow).

/** How long layer `layer` (from 1) is planned to take, in minutes, or null. */
export function layerMinutes(plan, layer) {
  if (!plan || !Number.isInteger(layer) || layer < 1 || layer >= plan.starts.length) return null;
  return plan.starts[layer] - plan.starts[layer - 1];
}

/** How far through the plan the job is, 0…1: by the printer's countdown (`remaining` minutes), kept inside the layer it
 *  says it is printing — the countdown is in whole minutes and a print can run ahead of or behind its plan, but the
 *  layer is known. null when the printer gives no countdown. */
export function planPosition(plan, remaining, layer) {
  if (remaining == null) return null;
  const starts = plan.starts, end = starts.at(-1);
  let now = plan.first - remaining;
  if (layer != null) {
    if (layer >= 1 && layer < starts.length) now = Math.min(Math.max(now, starts[layer - 1]), starts[layer]);
    else if (layer < 1) now = Math.min(now, starts[0]);
  }
  return Math.min(1, Math.max(0, now / end));
}

/** A layer's planned time, short: 17 S · 5 MIN · 11 MIN. */
export const pace = (minutes) => (minutes < 1.5 ? `${Math.round(minutes * 60)} S` : `${Math.round(minutes)} MIN`);

const rgbOf = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const hexOf = (rgb) => `#${rgb.map((c) => Math.round(c).toString(16).padStart(2, '0')).join('')}`;
/** '#rrggbb' a → b by t (0…1). */
export const blend = (a, b, t) => { const x = rgbOf(a), y = rgbOf(b); return hexOf(x.map((c, i) => c + (y[i] - c) * t)); };

/** A layer's colour on the heat map: 0 (a quick layer) … 1 (a slow one) → heat.fast, through heat.mid, to heat.slow. */
export const heatColour = (slowness, heat) => (slowness >= 0.5 ? blend(heat.mid, heat.slow, (slowness - 0.5) * 2) : blend(heat.fast, heat.mid, slowness * 2));

/**
 * The bar of a plan, `width` px long (its length is the job's time), as what to draw:
 *   prep    {x1, label}: the stretch before the first layer, and whether 'PREP' fits in it
 *   spans   [{x0, x1, colour}]: each layer wide enough to show, in its heat colour
 *   rules   [{x, tall}]: where one layer ends and the next begins — a line the bar's height between layers wide
 *           enough to tell apart, a tick along the bottom edge between narrower ones
 *   labels  [{x, text, raised}]: the layers' numbers, centred on x — every layer its number fits in, and among the
 *           crowded ones every heat.every-th where there is room (`raised` clear of the ticks)
 * heat: printer.js HEAT; measure(text) → its width in px at the size the numbers are set in.
 */
export function heatBar(plan, width, heat, measure) {
  const { starts, slowness } = plan, end = starts.at(-1);
  const x = (minutes) => Math.round((width * minutes) / end / heat.grid) * heat.grid;
  const fits = (text, room) => measure(text) + heat.pad <= room;
  const bar = { prep: { x1: x(starts[0]), label: fits('PREP', x(starts[0])) }, spans: [], rules: [], labels: [] };
  let labelledTo = 0; // the right edge of the last number placed
  for (let i = 0; i + 1 < starts.length; i++) {
    const x0 = x(starts[i]), x1 = x(starts[i + 1]), wide = x1 - x0, text = String(i + 1);
    if (wide > 0) bar.spans.push({ x0, x1, colour: heatColour(slowness[i] ?? 0, heat) });
    if (x0 > 0 && wide >= heat.tick) bar.rules.push({ x: x0, tall: wide >= heat.rule });
    if (wide >= heat.rule && fits(text, wide)) {
      bar.labels.push({ x: (x0 + x1) / 2, text, raised: false });
      labelledTo = x1;
    } else if ((i + 1) % heat.every === 0) {
      const half = measure(text) / 2 + heat.pad / 2;
      if (x0 - half > labelledTo + heat.gap && x0 + half < width - heat.pad) {
        bar.labels.push({ x: x0, text, raised: true });
        labelledTo = x0 + half;
      }
    }
  }
  return bar;
}

// ---- the spools: will each last the job? The plan's `filament` [{filament, grams}]: for each of the job's filaments
// (its T0, T1…), grams[k] the grams it has used by starts[k] — by the start of layer k + 1, the last by the job's end.

/** Grams of one filament used by plan minute `t`: its figures joined in straight lines, from none at the job's start. */
export function usedBy(starts, grams, t) {
  if (t <= starts[0]) return starts[0] > 0 ? (grams[0] * Math.max(0, t)) / starts[0] : grams[0];
  if (t >= starts.at(-1)) return grams.at(-1);
  let lo = 0, hi = starts.length - 1; // starts[lo] < t <= starts[hi]
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (starts[mid] < t) lo = mid; else hi = mid; }
  const span = starts[hi] - starts[lo];
  return grams[lo] + (span > 0 ? ((grams[hi] - grams[lo]) * (t - starts[lo])) / span : 0);
}

/** When the filament's use first reaches `target` grams: {minute (plan minutes, never before t0), layer (from 1; 0 in
 *  the preparation)}, or null if the job never uses that much. */
export function reachedAt(starts, grams, target, t0) {
  for (let k = 0; k < grams.length; k++) {
    if (grams[k] < target) continue;
    const [g0, m0] = k ? [grams[k - 1], starts[k - 1]] : [0, 0];
    const minute = m0 + (grams[k] > g0 ? ((starts[k] - m0) * (target - g0)) / (grams[k] - g0) : 0);
    return { minute: Math.max(minute, t0), layer: k };
  }
  return null;
}

/**
 * Will each spool the job feeds from last it? plan: with `filament` (above); ams: the service's (its `mapping`: the
 * job's filaments → the slots feeding them, and each tray's `grams` left); `t` the plan minute the job is at; cfg
 * printer.js SPOOLS. → Map slot → {need (grams still to use), left (grams on the spool, null when the AMS can't tell),
 * level: 'short' (it runs out: `out` {minute, layer} when), 'tight' (less than cfg.tightGrams or cfg.tightShare of the
 * need to spare: the AMS's figure is an estimate), 'ok', or null (left unknown)}. A filament the printer maps to no
 * slot is left out — unless the job has only the one, which is the slot feeding now. Empty without the plan's figures.
 */
export function spoolForecast(plan, ams, t, cfg) {
  const out = new Map();
  if (!plan?.filament || t == null) return out;
  const feeds = new Map(); // slot → its grams by each start: two of the job's filaments on one spool add up
  for (const f of plan.filament) {
    const slot = ams?.mapping?.[f.filament] ?? (plan.filament.length === 1 ? ams?.active ?? null : null);
    if (slot == null) continue;
    const sum = feeds.get(slot);
    feeds.set(slot, sum ? sum.map((g, k) => g + f.grams[k]) : f.grams);
  }
  const trays = [...(ams.units ?? []).flatMap((u) => u.trays), ...(ams.external ? [ams.external] : [])];
  for (const [slot, grams] of feeds) {
    const used = usedBy(plan.starts, grams, t), need = Math.max(0, grams.at(-1) - used);
    if (need < cfg.minGrams) continue; // done with this one
    const left = trays.find((x) => x.slot === slot && !x.empty)?.grams ?? null;
    const level = left == null ? null : need > left ? 'short' : left - need < Math.max(cfg.tightGrams, cfg.tightShare * need) ? 'tight' : 'ok';
    out.set(slot, { need, left, level, out: level === 'short' ? reachedAt(plan.starts, grams, used + left, t) : null });
  }
  return out;
}

/** The AMS's heading and its lines: a line per loaded slot; the empty ones named in the heading (SLOTS 3, 4 EMPTY). */
function amsView(unit, trays) {
  const empty = trays.filter((t) => t.empty).map((t) => t.label);
  return {
    title: [...(unit ? [unit.humidity != null ? `${whole(unit.humidity)}% RH` : null, unit.temp != null ? `${whole(unit.temp)} °C` : null,
      unit.drying ? `DRYING ${duration(unit.dry_minutes)}` : null] : ['NOT FITTED']),
    empty.length ? `${empty.length > 1 ? 'SLOTS' : 'SLOT'} ${empty.join(', ')} EMPTY` : null].filter(Boolean).join(' · '),
    trays: trays.filter((t) => !t.empty),
  };
}

function heater(t) {
  if (!t || t.now == null) return null;
  return { value: whole(t.now), note: t.target > 0 ? `TARGET ${whole(t.target)} °C` : 'HEATER OFF', heating: t.target > 0 && t.now < t.target - 2 };
}

/** A tray as the AMS row shows it; `f` its spoolForecast entry while the job uses it, `outClock` (now, minutes) → when
 *  it runs out on the wall clock. `level`: the forecast's short (alarm) or tight (warn), else ''. */
function tray(t, active, f, outClock) {
  const label = t.slot === TRAY_EXTERNAL ? 'EXT' : t.slot >= TRAY_HT ? `HT${t.slot - TRAY_HT + 1}` : String((t.slot % 4) + 1);
  if (t.empty) return { label, empty: true, active: false, name: 'EMPTY', remain: '', colour: null, level: '' };
  const g = (v) => `${Math.max(1, Math.round(v))} G`;
  const remain = f?.level === 'short' ? (f.out ? `RUNS OUT ${outClock(f.out.minute)}` : 'TOO LITTLE')
    : f?.level === 'tight' ? `${g(f.left - f.need)} SPARE`
      : f ? `NEEDS ${g(f.need)}` : t.slot === active ? 'FEEDING' : t.remain != null ? `${t.remain}% LEFT` : '';
  return { label, empty: false, active: t.slot === active, name: t.name, colour: t.colour, ink: t.colour ? inkOn(t.colour) : '#000', remain,
    level: f?.level === 'short' ? 'alarm' : f?.level === 'tight' ? 'warn' : '' };
}

/** A setting the job's objects override (the plan service's `objects` {key: [values]}) → the cell's note: OBJECTS 0.12. */
const objectsNote = (objects, key, f = String) => (objects?.[key]?.length ? `OBJECTS ${objects[key].map(f).join(' · ')}` : '');

/** A layer height in mm, as Studio's presets name it: 0.2 → 0.20 MM. */
const mm = (v) => `${Number(v).toFixed(2)} MM`;

/**
 * The plan service's settings for the job (printer.js PLAN, SETTINGS) → the cells
 * listed while it prints: `process` (the preset, and whether it was edited or the objects carry their own settings),
 * `filament` (the grams it uses) and `cells` [{label, value, note}] — layer height, walls, infill, supports. null
 * settings (a job the plan service doesn't know, or not asked yet) → the same cells, dashed.
 */
export function settingsView(st, cfg) {
  const dash = (v, f) => (v == null ? '—' : f(v));
  const o = st?.objects;
  const support = st?.support?.match(/^([a-z_]+)(?:\((\w+)\))?$/i);
  return {
    process: {
      value: st?.preset ? st.preset.toUpperCase() : '—',
      note: [st?.edited ? 'UNSAVED EDITS' : '', o && Object.keys(o).length ? 'PER-OBJECT SETTINGS' : ''].filter(Boolean).join(' · '),
    },
    filament: { value: dash(st?.weight, (g) => `${Math.round(g)} G`), note: '' },
    cells: [
      { id: 'layer-height', label: 'LAYER HEIGHT', value: dash(st?.layer, mm), note: objectsNote(o, 'layer_height') },
      { id: 'walls', label: 'WALLS', value: dash(st?.walls, String), note: objectsNote(o, 'wall_loops') },
      { id: 'infill', label: 'INFILL', value: dash(st?.infill, (p) => `${p}%`),
        note: objectsNote(o, 'sparse_infill_density') || (st?.pattern ? cfg.patterns[st.pattern] ?? st.pattern.toUpperCase() : '') },
      { id: 'support', label: 'SUPPORT', value: !st ? '—' : !st.support ? 'NONE' : support ? support[1].toUpperCase() : st.support.toUpperCase(),
        note: objectsNote(o, 'enable_support', (v) => (v === '1' ? 'ON' : 'OFF')) || (support?.[2] ? support[2].toUpperCase() : '') },
    ],
  };
}

const joined = (...parts) => parts.filter(Boolean).join(' · ');

/** settingsView's answer → the chips under SLICED AS, each {value, small}: the figure, then what it is (and what the
 *  objects set for themselves). Infill's pattern names it (15% GYROID); no supports reads NO SUPPORT. */
export function settingsChips(st) {
  const cell = Object.fromEntries(st.cells.map((c) => [c.id, c]));
  const { infill, support } = cell;
  return [
    { value: cell['layer-height'].value, small: joined('LAYERS', cell['layer-height'].note) },
    { value: cell.walls.value, small: joined('WALLS', cell.walls.note) },
    { value: infill.value, small: !infill.note ? 'INFILL' : infill.note.startsWith('OBJECTS') ? joined('INFILL', infill.note) : infill.note },
    support.value === 'NONE' ? { value: 'NO', small: 'SUPPORT' } : { value: support.value, small: joined('SUPPORT', support.note) },
    { value: st.filament.value, small: 'FILAMENT' },
  ];
}

/** printerView's answer → the chips under PRINTER, each {value, small, level?}: the speed, the nozzle, and the worst
 *  fault in its level's colour (NO FAULTS in the accent: `ok`). Dashes while the printer isn't heard from. */
export function machineChips(v) {
  if (!v.live) return [{ value: '—', small: 'SPEED' }, { value: '—', small: 'NOZZLE' }, { value: '—', small: 'FAULTS' }];
  const worst = v.faults[0];
  return [
    { value: v.job?.speed ?? '—', small: 'SPEED' },
    v.nozzle ? { value: v.nozzle.value, small: v.nozzle.note } : { value: '—', small: 'NOZZLE' },
    !worst ? { value: 'NO FAULTS', small: '', level: 'ok' }
      : { value: worst.word, small: v.faults.length > 1 ? `${v.faults.length} FAULTS` : worst.code, level: worst.level },
  ];
}

/**
 * feed {state, heardAt} → the screen. `status` {word, note, level} always; everything else null unless the printer is
 * heard from (never the last good figures under a dead link).
 * cfg: printer.js {FEED, STATES, STAGES, SPEEDS, FAULTS, TEMPS, COOL}; feed.history: the service's heater history (the bed's cooling);
 * feed.plan: {job, …the plan} when the plan service had one for a job of that name (printer.js PLAN) — it counts only
 * for the job the printer names now, and gives `job.bar` {plan, along 0…1, done} (the progress bar as a heat map of the
 * layers, a line at `along`) and `job.pace` (how long the layer being printed takes).
 * `titled`: the state is the title (`title`: PRINTING while a job runs, PRINTED once it has — cfg.SCREEN.stateTitles), and
 * the status block makes way for the job's `settings` (settingsView of feed.settings, which counts only for the job the
 * printer names, as the plan). While it runs, what the printer is doing within the job, if anything, is `job.stage`
 * (the LAYER cell's note, over its pace). `faults`: faultsView — each fault's severity and Bambu's words for it.
 * `faultPause`: the printer stopped the job itself over a fault and waits for someone (the service's job.fault_pause).
 * `alert`: an alert an external tool put up on the service (its state.alert), e.g. the wrong file was sent; or null.
 * `device`: the printer's {name, model} as it announces itself on the LAN (the service's state.device), or null —
 * kept while it is offline, as the service still knows it.
 */
export function printerView(feed, now, cfg) {
  const none = { live: false, printing: false, titled: false, title: cfg.SCREEN.title, settings: null, job: null, gauges: null, fans: null, ams: null,
    nozzle: null, planFor: null, overlay: null, faults: [], faultPause: false, alert: null, device: null };
  if (!feedLive(feed, now, cfg.FEED.staleSeconds)) return { ...none, status: { word: 'NO LINK', note: 'PRINTER SERVICE SILENT', level: 'stale' } };
  const s = feed.state;
  if (!s.online) return { ...none, device: s.device ?? null, status: { word: 'OFFLINE', note: s.mqtt ? 'PRINTER NOT REPORTING' : 'POWERED OFF OR OUT OF REACH', level: 'stale' } };

  const j = s.job, known = cfg.STATES[j.state];
  const stage = s.printing && j.stage > 0 ? cfg.STAGES[j.stage] ?? `STAGE ${j.stage}` : '';
  const speed = cfg.SPEEDS[j.speed];
  const faults = faultsView(s.faults, s.fault_text, cfg.FAULTS);
  const status = {
    word: known?.word ?? j.state, level: known?.level ?? 'idle',
    note: faults.length && !s.printing && j.state === 'FAILED' ? `FAULT ${faults[0].code}` : stage || (s.printing && speed ? `${speed} SPEED` : ''),
  };
  const idle = j.state === 'IDLE' || j.state === 'UNKNOWN';
  const counting = s.printing && j.remaining != null && j.percent != null && (j.remaining > 0 || j.percent > 0);
  // the two time cells: the job's countdown while it runs; once it is over, the plate's — how long until the bed is cool
  // enough to take the part off, and when that is
  let times = [{ label: 'REMAINING', value: counting ? duration(j.remaining) : '—' }, { label: 'FINISH', value: counting ? finishAt(now, j.remaining) : '—' }];
  const over = !s.printing && (j.state === 'FINISH' || j.state === 'FAILED');
  if (over && s.temps.bed.now != null && !(s.temps.bed.target > 0)) {
    const C = cfg.COOL, hot = coolingBed(s, C);
    const left = hot == null ? 0 : coolingMinutes([...historySeries(feed.history, 'bed').filter(([t]) => t < s.at), [s.at, hot]], C);
    times = hot == null ? [{ label: `BED UNDER ${C.target} °C`, value: 'COOL' }, { label: 'FINISH', value: '—' }]
      : left == null ? [{ label: `BED ${C.target} °C IN`, value: 'ESTIMATING' }, { label: `BED ${C.target} °C AT`, value: '—' }]
        : [{ label: `BED ${C.target} °C IN`, value: duration(Math.max(1, left)) }, { label: `BED ${C.target} °C AT`, value: finishAt(now, left) }];
  }
  const percent = idle || j.percent == null ? null : Math.max(0, Math.min(100, Math.round(j.percent)));
  const plan = !idle && feed.plan && feed.plan.job === j.name ? feed.plan : null;
  const done = j.state === 'FINISH';
  // where the job is on its plan: its end once it is over; else by the countdown, or failing that the printer's percentage
  const along = !plan ? null : done ? 1 : planPosition(plan, j.remaining, j.layer) ?? (percent == null ? null : percent / 100);
  const each = s.printing && plan ? layerMinutes(plan, j.layer) : null;
  // the spools: will each last the job? Only while it prints and its place on the plan is known
  const tNow = s.printing && plan && along != null ? along * plan.starts.at(-1) : null;
  const spools = s.printing ? spoolForecast(plan, s.ams, tNow, cfg.SPOOLS) : new Map();
  // a plan minute → the wall clock: the plan's minutes run at the pace of the printer's own countdown
  const planLeft = plan && tNow != null ? plan.starts.at(-1) - tNow : 0;
  const rate = j.remaining > 0 && planLeft > 0 ? j.remaining / planLeft : 1;
  const outClock = (minute) => finishAt(now, (minute - tNow) * rate);
  const running = s.printing && j.state === 'RUNNING';
  const stateTitle = cfg.SCREEN.stateTitles[j.state] ?? null; // PRINTING / PRINTED: the title says it, the settings take the status block's room
  const job = {
    times,
    name: idle ? '' : jobName(j.name),
    kind: j.system ? 'PRINTER ROUTINE' : 'JOB',
    percent,
    layer: !idle && j.layers ? `${whole(j.layer ?? 0)} / ${whole(j.layers)}` : '—',
    pace: each ? `${pace(each)} EACH` : '',
    stage: running ? stage : '',
    // where a spool runs out, on the bar
    bar: plan && along != null ? { plan, along, done, outs: [...spools.values()].filter((f) => f.out).map((f) => f.out.minute / plan.starts.at(-1)) } : null,
    speed: speed ?? '—',
  };
  const unit = s.ams.units[0] ?? null; // one AMS on this printer; a second would want a second row
  const trays = [...s.ams.units.flatMap((u) => u.trays), ...(s.ams.external && (!s.ams.external.empty || s.ams.active === TRAY_EXTERNAL) ? [s.ams.external] : [])];
  return {
    live: true, printing: s.printing, titled: !!stateTitle, status, job, device: s.device ?? null,
    title: stateTitle ?? cfg.SCREEN.title,
    settings: stateTitle ? settingsView(feed.settings && feed.settings.job === j.name ? feed.settings : null, cfg.SETTINGS) : null,
    gauges: Object.fromEntries(cfg.TEMPS.map((t) => [t.id, heater(s.temps[t.id])])),
    fans: { part: s.fans.part, aux: s.fans.aux, chamber: s.fans.chamber },
    ams: amsView(unit, trays.map((t) => tray(t, s.ams.active, spools.get(t.slot), outClock))),
    nozzle: s.nozzle.diameter != null ? { value: `${s.nozzle.diameter} MM`, note: NOZZLES[s.nozzle.type.slice(0, 2)] ?? s.nozzle.type } : null,
    faults,
    faultPause: j.fault_pause === true,
    alert: typeof s.alert === 'string' && s.alert ? s.alert : null,
    // the job whose plan the bar wants (printer.js PLAN), as the printer names it: none while it stands idle
    planFor: idle || !j.name ? null : { job: j.name, printing: s.printing },
    // the job's walls over the camera (printer.js OVERLAY): only while it prints its layers, the plate at a layer's top
    // or, past the last, where the end g-code has lowered it: told by the heaters it has turned off (`off`)
    overlay: running && j.layer >= 1 ? { layer: j.layer, off: ['bed', 'nozzle'].filter((h) => s.temps?.[h]?.target === 0) } : null,
  };
}

const LEVEL_RANK = { alarm: 0, warn: 1, info: 2 };

/**
 * The printer's fault codes (the service's `faults`: HMS 0700-2500-0002-0001, the job's error 0500-8051) and
 * Bambu's words for them (`texts` {code: text}, the service's fault_text) → [{code, word, level, text}], worst first
 * (Bambu's order among equals): `word` the severity (cfg = printer.js FAULTS), `level` alarm / warn / info, `text` what
 * Bambu says the fault is, or cfg.unknown.
 */
export function faultsView(codes, texts, cfg) {
  const one = (code) => {
    const groups = code.split('-');
    const kind = groups.length === 4 ? cfg.severities[parseInt(groups[2], 16)] ?? { word: 'FAULT', level: 'warn' } : cfg.job;
    return { code, ...kind, text: texts?.[code] ?? cfg.unknown };
  };
  return (codes ?? []).map(one).map((f, i) => [f, i]).sort(([a, i], [b, k]) => LEVEL_RANK[a.level] - LEVEL_RANK[b.level] || i - k).map(([f]) => f);
}

/**
 * Minutes until a cooling reading falls to cool.target: Newton's cooling towards cool.ambient, the rate a least-squares
 * fit of ln(T − ambient) over the falling tail of `series` ([[t, °C]] ascending, the last the newest), at most
 * cool.windowSeconds of it. 0 when already there; null while the tail is too short to fit (under cool.minSeconds or
 * cool.minDrop °C of fall) or isn't falling.
 */
export function coolingMinutes(series, cool) {
  if (!series.length) return null;
  const [tEnd, last] = series.at(-1);
  if (last <= cool.target) return 0;
  let i = series.length - 1;
  while (i > 0 && series[i - 1][1] >= series[i][1] - 0.5 && tEnd - series[i - 1][0] <= cool.windowSeconds) i--; // back while it was no cooler before
  const tail = series.slice(i).filter(([, v]) => v > cool.ambient);
  if (tail.length < 3 || tEnd - tail[0][0] < cool.minSeconds || tail[0][1] - last < cool.minDrop) return null;
  const xs = tail.map(([t]) => t - tEnd), ys = tail.map(([, v]) => Math.log(v - cool.ambient));
  const n = tail.length, mx = xs.reduce((a, b) => a + b, 0) / n, my = ys.reduce((a, b) => a + b, 0) / n;
  const slope = xs.reduce((a, x, k) => a + (x - mx) * (ys[k] - my), 0) / xs.reduce((a, x) => a + (x - mx) ** 2, 0);
  if (!(slope < 0)) return null;
  return Math.log((last - cool.ambient) / (cool.target - cool.ambient)) / -slope / 60;
}

/** The job is over and the plate is cooling: the bed's reading while it is still above cool.target, else null. */
function coolingBed(s, cool) {
  const bed = s.temps.bed;
  const over = !s.printing && (s.job.state === 'FINISH' || s.job.state === 'FAILED');
  return over && bed.now != null && !(bed.target > 0) && bed.now > cool.target ? bed.now : null;
}


/** The service's `history` event → one heater's [[t, v]] (nulls dropped). */
export function historySeries(history, id) {
  const i = history?.series.indexOf(id) ?? -1;
  return i < 0 ? [] : history.samples.filter((row) => row[i + 1] != null).map((row) => [row[0], row[i + 1]]);
}
