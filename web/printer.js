// The Printer screen's settings: the frame, the job's progress bar, the camera overlay and its lens, and the words for
// the printer's states, stages and faults. The live data comes from the printer service's event stream (config.js
// `feed`: the printer's own MQTT report, about once a second, as Server-Sent Events); the optional plan, toolpath and
// power sources are set in config.json (config.js).

export const DESIGN = { w: 1920, h: 1080 }; // the design space, scaled to fit the window
export const POLL_SECONDS = 60; // the power figure's Prometheus poll
export const STALE_AFTER = 600; // seconds without Prometheus before the cap reads LINK LOST (the printer's own feed is judged by FEED)
export const ACCENT = '#8fe388'; // the frame's colour; `?accent=%23rrggbb` overrides it
// While a job is printing (RUNNING) or once it has printed (FINISH) the title says so and the status block under it
// gives its room to the job's settings: the state is the title, and a running job's stage the LAYER cell's note. Any
// other state (getting ready, paused, failed, idle) keeps PRINTER and the status block.
export const SCREEN = { title: 'PRINTER', stateTitles: { RUNNING: 'PRINTING', FINISH: 'PRINTED' } };

// No `state` event for staleSeconds → NO LINK (the service sends one at least every 5 s); the service itself says when
// the printer has stopped reporting (`online`).
export const FEED = { staleSeconds: 15 };

// The job's plan from the plan service (config.js `plan`): how the job is planned to go, layer by layer — {first,
// starts, slowness}, minutes from the job's start — which turns the progress bar into a heat map of its layers, and
// the settings it was sliced with (SETTINGS). GET <plan>?job=<file>&printing=0|1 → {job, plan, settings}. Asked when
// the job on the printer changes, and again every retrySeconds while a job is printing with neither yet. Neither
// known → the plain bar and dashed settings.
export const PLAN = { retrySeconds: 20, timeoutSeconds: 8 };
// The bar as that heat map: its length is the job's time, each stretch coloured by how long the layer printed there
// takes — `slow` red through `mid` to `fast` green, on the job's own scale. What is still to come keeps `ahead` of its
// colour over the track. A layer at least `rule` px wide is ruled off from the one before and carries its number if
// it fits (in `--fs-body`, with `pad` px to spare); narrower ones down to `tick` px get a tick along the bottom edge,
// and among those every `every`th is numbered where there is `gap` px clear of the last number. Positions snap to
// `grid` px: half a design px, for a screen drawn at 2x.
export const HEAT = { slow: '#e04038', mid: '#f6bc32', fast: '#30b256', prep: '#566074', track: '#1d1a28', ahead: 0.36,
  rule: 12, tick: 3, every: 20, pad: 6, gap: 6, grid: 0.5 };

// The job over the chamber camera: the outer walls of the sliced g-code — the job as the printer will build it, where
// on the plate it will stand — drawn through the camera's lens (CAMERA) at the plate's height of the moment, as a
// translucent hologram. From the plan service (config.js `toolpath`): GET <toolpath>?job=<file>&printing=0|1 →
// {job, toolpath: {layers, bounds, quantum, bands}}, asked when the job changes and again every retrySeconds while a
// job prints with none. Shown only while the job prints its layers (RUNNING, layer ≥ 1: the plate's height is the
// layer's top). The picture is zoomed in on the job — at most `maxZoom`, as the camera's own 1680x1080 pixels are all
// there are — until it and its dimension lines fill the part of the box clear of the gauges and of any fault's caption,
// less `margin` [across, down] picture px a side (room for the figures on the lines). Early in a job the plate is up by
// the nozzle, at the top of the picture, and the walls to come reach above it: the picture moves down until their top
// is clear of the frame's. The view eases over `shiftSeconds` as the plate drops (printer-camera.js pictureView). The
// gauges lie along the box's foot, or down its left side while the job is a tall one (isTall). `printed`: what is already
// printed is drawn at this share of the rest (the real part shows through); `dim`: how much the glow darkens the
// picture behind it. `dims`: the job's size (the toolpath's `size`) drawn over it as dimension lines — width and depth
// `gap` mm out from its sides at the plate, height up its far corner, a `tick` mm stroke across each end, each figure
// on a pill `pill` picture px tall (printer-camera.js dimensions). `?printeroverlay=0` leaves it all off.
export const OVERLAY = { retrySeconds: 60, timeoutSeconds: 40,
  colour: ACCENT, gridMm: 10, scanSeconds: 7, printed: 0.22, dim: 0.18, fps: 30,
  margin: [100, 56], maxZoom: 2.5, shiftSeconds: 4,
  dims: { gap: 8, tick: 5, pill: 40 } };
// The chamber camera as a lens (printer-camera.js): OpenCV's fisheye model — focal lengths f, centre c (picture px),
// k1–k4 — and where it sits: r (rotation vector) and t (mm) take a point in the printer's world (the g-code's x, y; z up
// from the nozzle's plane) into the camera's frame. These defaults were fitted on an H2S chamber camera by
// tools/printer_camera_fit.py, to frames of a real print as the plate dropped 17 to 91 mm (0.5–3.4 px RMS per traced
// line). Refit if the overlay sits off the part on another printer, or the camera is moved or replaced.
export const CAMERA = { size: [1680, 1080], f: [1077.77, 1120.55], c: [840.16, 538.61], k: [-0.10474, 0.41, 0, 0], r: [1.758146, -0.805498, 0.662915], t: [24.683, 7.852, 47.412] };

// The job's key settings, listed while it prints: they come with the plan (PLAN), so a job the plan service doesn't
// know shows dashes. `objects` are the settings the job's objects override in Studio (a part printed at 0.12 under a
// 0.16 preset): a cell whose setting an object overrides says so in its note. `patterns`: Studio's infill pattern ids
// that are not one word, as they read on the screen.
export const SETTINGS = {
  patterns: { 'zig-zag': 'ZIG-ZAG', '3dhoneycomb': '3D HONEYCOMB', adaptivecubic: 'ADAPTIVE CUBIC', alignedrectilinear: 'ALIGNED RECTILINEAR',
    hilbertcurve: 'HILBERT CURVE', archimedeanchords: 'ARCHIMEDEAN', octagramspiral: 'OCTAGRAM SPIRAL', supportcubic: 'SUPPORT CUBIC',
    crosshatch: 'CROSS HATCH', 'tri-hexagon': 'TRI-HEXAGON', lateral_lattice: 'LATERAL LATTICE', lateral_honeycomb: 'LATERAL HONEYCOMB' },
};

// gcode_state → the status word and its level ('' = the accent; warn amber, alarm red, done pale, idle lavender)
export const STATES = {
  RUNNING: { word: 'PRINTING', level: '' },
  PREPARE: { word: 'PREPARING', level: '' },
  SLICING: { word: 'SLICING', level: '' },
  PAUSE: { word: 'PAUSED', level: 'warn' },
  FINISH: { word: 'COMPLETE', level: 'done' },
  FAILED: { word: 'FAILED', level: 'alarm' },
  IDLE: { word: 'STANDBY', level: 'idle' },
};
// stg_cur → what the printer is doing within the job (the firmware's stage ids); 0 is plain printing and says nothing
export const STAGES = {
  1: 'AUTO BED LEVELLING', 2: 'PREHEATING BED', 3: 'VIBRATION COMPENSATION', 4: 'CHANGING FILAMENT', 5: 'PAUSED · M400',
  6: 'PAUSED · FILAMENT RUNOUT', 7: 'HEATING NOZZLE', 8: 'CALIBRATING EXTRUSION', 9: 'SCANNING BED', 10: 'INSPECTING FIRST LAYER',
  11: 'IDENTIFYING BUILD PLATE', 12: 'CALIBRATING LIDAR', 13: 'HOMING TOOLHEAD', 14: 'CLEANING NOZZLE', 15: 'CHECKING NOZZLE TEMPERATURE',
  16: 'PAUSED BY USER', 17: 'PAUSED · FRONT COVER', 18: 'CALIBRATING LIDAR', 19: 'CALIBRATING FLOW', 20: 'PAUSED · NOZZLE TEMPERATURE',
  21: 'PAUSED · BED TEMPERATURE', 22: 'UNLOADING FILAMENT', 23: 'PAUSED · SKIPPED STEP', 24: 'LOADING FILAMENT', 25: 'CALIBRATING MOTOR NOISE',
  26: 'PAUSED · AMS LOST', 27: 'PAUSED · HEATBREAK FAN', 28: 'PAUSED · CHAMBER TEMPERATURE', 29: 'COOLING CHAMBER', 30: 'PAUSED BY G-CODE',
  31: 'MOTOR NOISE CHECK', 32: 'PAUSED · NOZZLE COVERED', 33: 'PAUSED · CUTTER ERROR', 34: 'PAUSED · FIRST LAYER ERROR', 35: 'PAUSED · NOZZLE CLOG',
  36: 'CHECKING ACCURACY', 37: 'CALIBRATING ACCURACY', 38: 'CHECKING ACCURACY', 39: 'CALIBRATING NOZZLE OFFSET', 40: 'HOT BED LEVELLING',
  41: 'CHECKING QUICK RELEASE', 42: 'CHECKING DOOR AND COVER', 43: 'CALIBRATING LASER', 44: 'CHECKING PLATFORM', 45: 'CHECKING CAMERA POSITION',
  46: 'CALIBRATING CAMERA', 47: 'BED LEVELLING · PHASE 1', 48: 'BED LEVELLING · PHASE 2', 49: 'HEATING CHAMBER', 50: 'COOLING BED',
  51: 'PRINTING CALIBRATION LINES',
};
export const SPEEDS = { 1: 'SILENT', 2: 'STANDARD', 3: 'SPORT', 4: 'LUDICROUS' };
// The printer's faults (its HMS list and the job's print error), each with Bambu's own words for it (the service's
// `fault_text`) in a caption across the foot of the camera, worst first; the FAULTS cell gives the worst one's level.
// An HMS code's third group is its severity, as Bambu ranks it (1 fatal, 2 serious, 3 common, 4 info); the two-group
// print error is the job's own.
export const FAULTS = {
  severities: { 1: { word: 'FATAL', level: 'alarm' }, 2: { word: 'SERIOUS', level: 'alarm' }, 3: { word: 'NOTICE', level: 'warn' }, 4: { word: 'INFO', level: 'info' } },
  job: { word: 'PRINT ERROR', level: 'warn' },
  unknown: 'NOT IN BAMBU’S LIST OF FAULT CODES', // a code the service has no words for
  shown: 2, // captions on the camera at most; the rest are counted
};

// The gauges under the camera: a heater's reading over the service's two hours of it, on a fixed scale lo…hi °C (about
// what the H2S's heater can reach), so a cold printer draws a low flat line and a warm-up reads as a climb.
export const TEMPS = [
  { id: 'nozzle', label: 'NOZZLE', color: '#ff9955', lo: 0, hi: 300 },
  { id: 'bed', label: 'BED', color: '#f5c242', lo: 0, hi: 120 },
  { id: 'chamber', label: 'CHAMBER', color: '#7fa3e6', lo: 0, hi: 65 },
];
// After a job ends the plate is left to cool before the part comes off: the screen says how long until the bed reads
// `target` °C. Newton's cooling towards `ambient` (the room's air; the bed never quite gets there), its rate fitted to
// the bed's own last `windowSeconds` of falling readings — once it has fallen for `minSeconds` and by `minDrop` °C;
// before that, ESTIMATING. Refitted on every reading, so the figure corrects itself as the bed nears the target.
// Will each spool last the job? The plan's `filament` (grams of each of the job's filaments used by each layer's start,
// from its g-code) against what the AMS says is left on the spool the printer feeds it from: a spool that runs out
// says when, in red, and is marked on the progress bar; one with less than `tightGrams` (or `tightShare` of what the
// job still needs) to spare says how little, in amber — the AMS's figure is its own estimate. Otherwise a spool the
// job uses says how much it still needs. A filament with under `minGrams` still to use is done with.
export const SPOOLS = { tightGrams: 15, tightShare: 0.1, minGrams: 0.5 };
export const COOL = { target: 30, ambient: 21, windowSeconds: 600, minSeconds: 120, minDrop: 2 };
export const FAN_COLOUR = '#cfa6e3';
// The power gauge, when config.json names a Prometheus query for it (config.js `power`): its label and unit come from
// there; a reading older than staleAfter seconds shows a dash. Its trend is the last two hours on a scale from 0 to its
// own peak, or `trendMin` W if that is higher, so an idle printer's few watts draw a low line.
export const POWER = { color: '#d08a4a', staleAfter: 300, leg: 'POWER', trendMin: 100 };

/** The frame's leg: the printer, the AMS and, with a power figure, its block. */
export const legFor = (power) => [
  { label: 'PRINTER', color: 'var(--accent)', flex: 3 },
  { label: 'AMS', color: 'var(--lav)', flex: 1 },
  ...(power ? [{ label: POWER.leg, color: POWER.color, flex: 1 }] : []),
];
