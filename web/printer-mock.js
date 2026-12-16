// The Printer screen's `?mock` feed (no service, no camera): `?printer=printing` (the default) | notice (printing, with
// two of the printer's notices up) | alert (printing, with an alert from an external tool up) | runout (printing, its
// spool too low to finish the job) | tall (printing, a job taller than it is wide) | paused (by hand) |
// fault (paused by the printer over a fault) | failed | finish | idle | offline | silent. The same shape as the
// service's events. Also the plan service's answers (plan, settings, toolpath) and a Prometheus that
// answers the power figure (config.js MOCK_CONFIG).

const tray = (slot, material, name, colour, remain, grams = remain == null ? null : remain * 10) => ({ slot, empty: false, material, name, colour, remain, grams });

const JOB = 'enclosure_lid_v3.gcode.3mf';
// The mock job's plan, as the plan service would answer (printer.js PLAN): 5 minutes of getting ready, three solid
// floor layers of 6 minutes, 116 quick ones, then the part widens — and four solid layers near the top. Layer 120
// starts 69.4 minutes in, where the mock's printing job is (95 of its 164 minutes left). Its one filament (T0, fed
// from slot 2) is used at an even 0.6 g a minute of printing: 94.4 g in all.
const PLAN = (() => {
  const starts = [5], slowness = [];
  for (let n = 1; n <= 286; n++) {
    const [minutes, slow] = n <= 3 ? [6, 1] : n < 120 ? [0.4, 0] : n >= 240 && n < 244 ? [3, 0.8] : [0.512, 0.1];
    starts.push(Math.round((starts.at(-1) + minutes) * 1000) / 1000);
    slowness.push(slow);
  }
  const grams = starts.map((m) => Math.round((m - starts[0]) * 0.6 * 100) / 100);
  return { job: JOB, first: starts.at(-1) - 0.5, starts, slowness, filament: [{ filament: 0, grams }] };
})();

// …and its settings, as the plan service would answer them with the plan (printer.js SETTINGS).
const SETTINGS = { job: JOB, preset: 'PETG Case 0.16mm v13', edited: false, objects: { seam_slope_min_length: ['14'] }, layer: 0.16, walls: 3,
  infill: 15, pattern: 'gyroid', support: null, weight: 94.43 };

// the faults each kind raises, with Bambu's words for them as the service sends them; the failed job's first code is
// one the list doesn't know
const FAULTS = {
  notice: { '0700-2500-0002-0001': 'AMS A uses printer power for drying during loading/printing. For better drying performance, please connect a power adapter.',
    '0300-9600-0003-0001': 'Front door open. Please stay safe while printing. Adjust door behavior in Settings > Print Options.' },
  paused: { '0700-2100-0002-0001': 'AMS A Slot 2 filament has run out. Please insert a new filament.' },
  // the H2S pausing itself: its AI monitoring saw purged filament piling up in the chute
  fault: { '0C00-0300-0003-0006': 'Purged filament may have piled up in the waste chute. Please check and clean the chute.',
    '0300-800A': 'A Filament pile-up was detected by AI Print Monitoring. Please clean filament from the waste chute.' },
  failed: { '0300-1200-0002-0001': null,
    '0300-0900-0002-0001': 'The extrusion motor is overloaded. The extruder may be clogged or the filament may be stuck in the tool head.' },
};

/** → {state, history, plan, settings} at `now` (unix s); state null = a service never heard from. */
export function mockPrinter(kind, now) {
  if (kind === 'silent') return { state: null, history: null, plan: null, settings: null };
  const faults = FAULTS[kind] ?? {};
  const alert = kind === 'alert' ? 'bracket_v2 is printing, but bracket_v3 replaced it (bracket_v3.gcode.3mf). Cancel it if that was not meant.' : null;
  const runout = kind === 'runout';
  if (kind === 'notice' || kind === 'alert' || kind === 'tall' || runout) kind = 'printing';
  const faultPause = kind === 'fault'; // as the printer reported that one: PAUSE, the job's error raised, no stage
  if (faultPause) kind = 'paused';
  const printing = ['printing', 'paused'].includes(kind);
  const hot = printing || kind === 'failed';
  const state = {
    online: kind !== 'offline', mqtt: kind !== 'offline', at: now, printing,
    job: {
      state: { printing: 'RUNNING', paused: 'PAUSE', failed: 'FAILED', finish: 'FINISH', idle: 'IDLE', offline: 'IDLE' }[kind] ?? 'RUNNING',
      name: kind === 'idle' ? '' : JOB, system: false, percent: { printing: 42, paused: 42, failed: 67, finish: 100 }[kind] ?? 0,
      layer: printing ? 120 : kind === 'failed' ? 191 : 0, layers: kind === 'idle' ? null : 286, remaining: printing ? 95 : 0,
      stage: kind === 'paused' && !faultPause ? 16 : printing ? 0 : -1, speed: 2, fault_pause: faultPause,
    },
    temps: {
      nozzle: { now: hot ? 249.4 : 38, target: printing ? 250 : 0 }, bed: { now: hot ? 80 : 44, target: printing ? 80 : 0 },
      chamber: { now: hot ? 48 : 34, target: printing ? 55 : 0 },
    },
    fans: { part: printing ? 80 : 0, aux: printing ? 30 : 0, chamber: 0 },
    ams: {
      active: printing ? 1 : null,
      units: [{ id: 0, humidity: 18, temp: 31.5, drying: false, dry_minutes: 0, trays: [
        tray(0, 'PLA', 'PLA Matte', '#f4f1e8', 80), tray(1, 'PETG', 'PETG Basic', '#2f6fd0', runout ? 3 : 64, runout ? 34 : undefined),
        tray(2, 'PLA', 'Support for PLA', '#d9d9d9', 43), { slot: 3, empty: true }] },
      { id: 128, humidity: 21, temp: 30, drying: false, dry_minutes: 0, trays: [tray(128, 'ASA', 'ASA', '#30343b', null)] }],
      external: { slot: 254, empty: true },
      mapping: [1], // the job's one filament, from slot 2
    },
    nozzle: { diameter: 0.4, type: 'HS01' }, wifi: -38,
    faults: Object.keys(faults),
    fault_text: Object.fromEntries(Object.entries(faults).filter(([, text]) => text)),
    alert,
    device: { name: 'Workshop Printer', model: 'H2S' }, // as it announces itself on the LAN
  };
  // two hours at the service's 10 s step: a warm-up 70 minutes ago, then holding
  const samples = [];
  for (let t = now - 7200; t <= now; t += 60) {
    const k = hot ? Math.min(1, Math.max(0, (t - (now - 4200)) / 300)) : 0, wobble = Math.sin(t / 240);
    samples.push([t, 38 + k * 211 + wobble * (k ? 1.5 : 0), 44 + k * 36, 34 + Math.min(1, Math.max(0, (t - (now - 4200)) / 2400)) * (hot ? 14 : 0),
      printing && t > now - 3600 ? (Math.floor(t / 600) % 3 ? 80 : 50) : 0]); // the part fan: on for the last hour, turned down for one ten minutes in three
  }
  if (kind === 'finish') { // the plate cooling for 15 minutes, Newton's way from 80 °C towards 21: 30 °C is about 15 minutes off
    for (const row of samples) if (row[0] >= now - 900) row[2] = 21 + 59 * Math.exp(-0.001047 * (row[0] - (now - 900)));
    for (const row of samples) if (row[0] < now - 900) row[2] = 80;
  }
  return { state, history: { step: 60, series: ['nozzle', 'bed', 'chamber', 'part'], samples }, plan: PLAN, settings: SETTINGS };
}

/** The mock job's walls, as the plan service would answer (printer.js OVERLAY): a 90 × 60 mm tray with rounded
 *  corners standing 57.2 mm tall in the middle of the plate, its 286 layers of 0.2 mm in bands of four — or, for the
 *  `tall` kind, a 50 × 50 mm vase of as many 0.5 mm layers, 143 mm tall. */
export function mockToolpath(kind) {
  const tall = kind === 'tall', step = tall ? 0.5 : 0.2;
  const q = 100, layers = Array.from({ length: 286 }, (_, i) => Math.round((i + 1) * step * 1000) / 1000);
  const loop = [], [x0, y0, x1, y1, rad] = tall ? [145, 135, 195, 185, 8] : [125, 130, 215, 190, 8];
  for (const [cx, cy, a0] of [[x1 - rad, y0 + rad, -90], [x1 - rad, y1 - rad, 0], [x0 + rad, y1 - rad, 90], [x0 + rad, y0 + rad, 180]]) {
    for (let a = a0; a <= a0 + 90; a += 15) loop.push(Math.round((cx + rad * Math.cos((a * Math.PI) / 180)) * q), Math.round((cy + rad * Math.sin((a * Math.PI) / 180)) * q));
  }
  loop.push(loop[0], loop[1]);
  const bands = [];
  for (let i = 0; i < layers.length; i += 4) bands.push({ z0: i ? layers[i - 1] : 0, z1: layers[Math.min(i + 3, layers.length - 1)], loops: [loop] });
  return { layers, bounds: [x0, y0, 0, x1, y1, layers.at(-1)], quantum: q, bands, size: [x1 - x0, y1 - y0, layers.at(-1)] };
}

/** A Prometheus for the power figure (config.js `power`): 10 W idling, its age query 20 s; over the last two hours the
 *  warm-up the mock's history shows 70 minutes ago (the bed's 1 kW for five minutes), then a printer's 150 W or so. */
export class MockPrometheus {
  constructor(power) { this.power = power; }
  async query(promql) { return promql === this.power.ageQuery ? 20 : 10; }
  async range(promql, seconds, step) {
    const end = Math.floor(Date.now() / 1000), out = [];
    for (let t = end - seconds; t <= end; t += step) {
      const ago = end - t;
      out.push([t, ago > 4200 ? 10 : ago > 3900 ? 1000 : 150 + 40 * Math.sin(t / 300)]);
    }
    return out;
  }
}
