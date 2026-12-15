#!/usr/bin/env node
// Unit tests for web/printer-logic.js — plain node asserts:  node tools/test_printer.mjs
import assert from 'node:assert/strict';
import { printerView, powerStale, coolingMinutes, feedLive, jobName, duration, finishAt, historySeries, inkOn,
  layerMinutes, planPosition, pace, blend, heatColour, heatBar, settingsView, settingsChips, machineChips, faultsView,
  usedBy, reachedAt, spoolForecast } from '../web/printer-logic.js';
import { mockPrinter } from '../web/printer-mock.js';

const CFG = {
  FEED: { staleSeconds: 15 },
  STATES: { RUNNING: { word: 'PRINTING', level: '' }, PAUSE: { word: 'PAUSED', level: 'warn' }, FINISH: { word: 'COMPLETE', level: 'done' }, FAILED: { word: 'FAILED', level: 'alarm' }, IDLE: { word: 'STANDBY', level: 'idle' } },
  STAGES: { 16: 'PAUSED BY USER', 7: 'HEATING NOZZLE' },
  SPEEDS: { 2: 'STANDARD' },
  TEMPS: [{ id: 'nozzle' }, { id: 'bed' }, { id: 'chamber' }],
  COOL: { target: 30, ambient: 21, windowSeconds: 600, minSeconds: 120, minDrop: 2 },
  SCREEN: { title: 'PRINTER', stateTitles: { RUNNING: 'PRINTING', FINISH: 'PRINTED' } },
  SETTINGS: { patterns: { adaptivecubic: 'ADAPTIVE CUBIC' } },
  SPOOLS: { tightGrams: 15, tightShare: 0.1, minGrams: 0.5 },
  FAULTS: { severities: { 1: { word: 'FATAL', level: 'alarm' }, 2: { word: 'SERIOUS', level: 'alarm' }, 3: { word: 'NOTICE', level: 'warn' }, 4: { word: 'INFO', level: 'info' } },
    job: { word: 'PRINT ERROR', level: 'warn' }, unknown: 'UNKNOWN CODE', shown: 2 },
};
const T = new Date(2026, 10, 11, 14, 0, 0).getTime() / 1000; // 14:00 local, a Wednesday
const feedOf = (kind, heardAgo = 1) => { const m = mockPrinter(kind, T); return { state: m.state, history: m.history, plan: null, heardAt: T - heardAgo }; };
const withPlan = (kind) => { const m = mockPrinter(kind, T); return { ...feedOf(kind), plan: m.plan, settings: m.settings }; };
let n = 0;
const test = (name, fn) => { fn(); n++; console.log('ok', name); };

test('feedLive: a state heard within staleSeconds', () => {
  assert.equal(feedLive({ state: null, heardAt: null }, T, 15), false);
  assert.equal(feedLive(feedOf('printing', 15), T, 15), true);
  assert.equal(feedLive(feedOf('printing', 16), T, 15), false);
});

test('powerStale: a value, young enough, from a Prometheus heard from recently', () => {
  assert.equal(powerStale({ value: 10, age: 20 }, T, T - 60, 300), false);
  assert.equal(powerStale({ value: 10, age: 0 }, T, T - 60, 300), false, 'no age query: judged by the link alone');
  assert.equal(powerStale(null, T, T - 60, 300), true, 'never read');
  assert.equal(powerStale({ value: null, age: 20 }, T, T - 60, 300), true, 'the query found nothing');
  assert.equal(powerStale({ value: 10, age: null }, T, T - 60, 300), true, 'the age query failed');
  assert.equal(powerStale({ value: 10, age: 301 }, T, T - 60, 300), true, 'its exporter stopped');
  assert.equal(powerStale({ value: 10, age: 20 }, T, T - 301, 300), true, 'Prometheus gone: never the last good figure');
});

test('jobName: no extension, underscores as spaces', () => {
  assert.equal(jobName('enclosure_lid_v3.gcode.3mf'), 'enclosure lid v3');
  assert.equal(jobName('auto_cali_for_user_param.gcode'), 'auto cali for user param');
  assert.equal(jobName('Bracket.3mf'), 'Bracket');
  assert.equal(jobName(undefined), '');
});

test('duration and finishAt', () => {
  assert.equal(duration(0), '0 MIN');
  assert.equal(duration(35), '35 MIN');
  assert.equal(duration(65), '1H 05M');
  assert.equal(duration(1570), '26H 10M');
  assert.equal(finishAt(T, 95), '15:35');
  assert.equal(finishAt(T, 12 * 60 + 15), 'THU 02:15', 'not today: the day named');
});

test('printing: the word, the job, the gauges, the spool feeding', () => {
  const v = printerView(feedOf('printing'), T, CFG);
  assert.equal(v.live, true);
  assert.deepEqual(v.status, { word: 'PRINTING', level: '', note: 'STANDARD SPEED' });
  assert.deepEqual(v.job, { times: [{ label: 'REMAINING', value: '1H 35M' }, { label: 'FINISH', value: '15:35' }], name: 'enclosure lid v3', kind: 'JOB', percent: 42, layer: '120 / 286', pace: '', stage: '', bar: null, speed: 'STANDARD' });
  assert.deepEqual(v.planFor, { job: 'enclosure_lid_v3.gcode.3mf', printing: true }, 'the plan is asked for by the name the printer reports');
  assert.deepEqual(v.gauges.nozzle, { value: '249', note: 'TARGET 250 °C', heating: false });
  assert.deepEqual(v.gauges.chamber, { value: '48', note: 'TARGET 55 °C', heating: true });
  assert.deepEqual(v.fans, { part: 80, aux: 30, chamber: 0 });
  assert.equal(v.ams.title, '18% RH · 32 °C · SLOT 4 EMPTY', 'an empty slot is named in the heading…');
  assert.deepEqual(v.ams.trays.map((t) => [t.label, t.name, t.remain, t.active]), [['1', 'PLA Matte', '80% LEFT', false], ['2', 'PETG Basic', 'FEEDING', true],
    ['3', 'Support for PLA', '43% LEFT', false], ['HT1', 'ASA', '', false]], '…and has no line; the AMS HT\'s slot is HT1');
  assert.deepEqual(v.device, { name: 'Workshop Printer', model: 'H2S' }, 'the printer as it announces itself');
  assert.deepEqual(v.nozzle, { value: '0.4 MM', note: 'HARDENED STEEL' });
  assert.deepEqual(v.overlay, { layer: 120, off: [] }, 'the walls at the layer being printed, both heaters on');
});

test('the end g-code turning the heaters off is the overlay\'s clue that the plate has been lowered', () => {
  const f = feedOf('printing');
  f.state.temps.bed.target = 0;
  assert.deepEqual(printerView(f, T, CFG).overlay.off, ['bed']);
  f.state.temps.nozzle.target = 0;
  assert.deepEqual(printerView(f, T, CFG).overlay.off, ['bed', 'nozzle']);
  f.state.temps.bed.target = null; // not reported: not taken as off
  assert.deepEqual(printerView(f, T, CFG).overlay.off, ['nozzle']);
});

test('paused on a fault: faultPause is the service\'s job.fault_pause, and only under a live link to a printer that reports', () => {
  assert.equal(printerView(feedOf('fault'), T, CFG).faultPause, true);
  assert.deepEqual(printerView(feedOf('fault'), T, CFG).faults.map((f) => f.code), ['0C00-0300-0003-0006', '0300-800A']);
  assert.equal(printerView(feedOf('fault'), T, CFG).status.word, 'PAUSED');
  assert.equal(printerView(feedOf('paused'), T, CFG).faultPause, false, 'paused by hand, though a notice is up');
  for (const kind of ['printing', 'notice', 'failed', 'finish', 'idle']) assert.equal(printerView(feedOf(kind), T, CFG).faultPause, false, kind);
  assert.equal(printerView(feedOf('fault', 16), T, CFG).faultPause, false, 'no link: fail closed');
  const dark = feedOf('fault'); dark.state.online = false;
  assert.equal(printerView(dark, T, CFG).faultPause, false, 'the printer stopped reporting');
  const older = feedOf('fault'); delete older.state.job.fault_pause;
  assert.equal(printerView(older, T, CFG).faultPause, false, 'a service that does not say');
});

test('alert: an alert from the service, only under a live link; none from an older service', () => {
  const f = feedOf('printing'); f.state.alert = 'bracket_v2 was replaced by bracket_v3.';
  assert.equal(printerView(f, T, CFG).alert, 'bracket_v2 was replaced by bracket_v3.');
  assert.equal(printerView(feedOf('printing'), T, CFG).alert, null, 'a service that does not say');
  const cleared = feedOf('printing'); cleared.state.alert = null;
  assert.equal(printerView(cleared, T, CFG).alert, null);
  const silent = feedOf('printing', 16); silent.state.alert = 'x';
  assert.equal(printerView(silent, T, CFG).alert, null, 'no link: nothing stale on the screen');
});

test('paused: amber, the stage as the note; an unknown stage by its number', () => {
  const f = feedOf('paused');
  assert.deepEqual(printerView(f, T, CFG).status, { word: 'PAUSED', level: 'warn', note: 'PAUSED BY USER' });
  f.state.job.stage = 77;
  assert.equal(printerView(f, T, CFG).status.note, 'STAGE 77');
});

test('failed: red with its fault; complete: no countdown; standby: no job', () => {
  const failed = printerView(feedOf('failed'), T, CFG);
  assert.deepEqual(failed.status, { word: 'FAILED', level: 'alarm', note: 'FAULT 0300-1200-0002-0001' });
  assert.equal(failed.job.times[0].label, 'BED 30 °C IN', 'a failed job leaves a hot plate too');
  const done = printerView(feedOf('finish'), T, CFG);
  assert.equal(done.status.word, 'COMPLETE');
  assert.equal(done.job.percent, 100);
  assert.equal(done.gauges.nozzle.note, 'HEATER OFF');
  const idle = printerView(feedOf('idle'), T, CFG);
  assert.equal(idle.status.word, 'STANDBY');
  assert.equal(idle.job.name, '');
  assert.equal(idle.job.percent, null);
  assert.equal(idle.job.layer, '—');
});

test('faults: severity from the code, Bambu\'s words or the unknown line, worst first', () => {
  const texts = { '0300-9600-0003-0001': 'Front door open.', '0700-2500-0002-0001': 'AMS A uses printer power for drying.', '0500-8051': 'Build plate mismatch.' };
  assert.deepEqual(faultsView(['0300-9600-0003-0001', '0500-8051', '0C00-0100-0004-0001', '0700-2500-0002-0001'], texts, CFG.FAULTS), [
    { code: '0700-2500-0002-0001', word: 'SERIOUS', level: 'alarm', text: 'AMS A uses printer power for drying.' },
    { code: '0300-9600-0003-0001', word: 'NOTICE', level: 'warn', text: 'Front door open.' },
    { code: '0500-8051', word: 'PRINT ERROR', level: 'warn', text: 'Build plate mismatch.' },
    { code: '0C00-0100-0004-0001', word: 'INFO', level: 'info', text: 'UNKNOWN CODE' },
  ]);
  assert.deepEqual(faultsView(undefined, undefined, CFG.FAULTS), [], 'an older service: no faults list');
  assert.deepEqual(faultsView(['0300-9600-0003-0001'], undefined, CFG.FAULTS)[0].text, 'UNKNOWN CODE', 'a service without the list: codes only');
  const v = printerView(feedOf('notice'), T, CFG);
  assert.deepEqual(v.faults.map((f) => [f.word, f.code]), [['SERIOUS', '0700-2500-0002-0001'], ['NOTICE', '0300-9600-0003-0001']]);
  assert.equal(v.titled, true, 'a notice while printing leaves the title and settings be');
  assert.deepEqual(printerView(feedOf('printing'), T, CFG).faults, []);
  assert.equal(printerView(feedOf('failed'), T, CFG).faults[0].text, 'UNKNOWN CODE');
});

test('a state the page has no word for shows as the firmware spells it', () => {
  const f = feedOf('printing'); f.state.job.state = 'CALIBRATING'; f.state.printing = false;
  assert.deepEqual(printerView(f, T, CFG).status, { word: 'CALIBRATING', level: 'idle', note: '' });
});

test('never the last good figures: a silent service is NO LINK, a printer not reporting is OFFLINE', () => {
  const silent = printerView(feedOf('printing', 60), T, CFG);
  assert.deepEqual(silent.status, { word: 'NO LINK', note: 'PRINTER SERVICE SILENT', level: 'stale' });
  assert.equal(silent.job, null); assert.equal(silent.gauges, null); assert.equal(silent.ams, null);
  assert.equal(printerView({ state: null, heardAt: null }, T, CFG).status.word, 'NO LINK');
  const off = printerView(feedOf('offline'), T, CFG);
  assert.deepEqual(off.status, { word: 'OFFLINE', note: 'POWERED OFF OR OUT OF REACH', level: 'stale' });
  assert.equal(off.gauges, null);
  assert.deepEqual(off.device, { name: 'Workshop Printer', model: 'H2S' }, 'offline: still named');
  assert.equal(silent.device, null);
  const quiet = feedOf('offline'); quiet.state.mqtt = true;
  assert.equal(printerView(quiet, T, CFG).status.note, 'PRINTER NOT REPORTING');
});

test('the external spool shows only when loaded or feeding', () => {
  const f = feedOf('printing');
  assert.equal(printerView(f, T, CFG).ams.trays.length, 4);
  f.state.ams.units[0].trays[0] = { slot: 0, empty: true };
  assert.equal(printerView(f, T, CFG).ams.title, '18% RH · 32 °C · SLOTS 1, 4 EMPTY');
  f.state.ams.units = [];
  assert.equal(printerView(f, T, CFG).ams.title, 'NOT FITTED');
  f.state.ams.units = feedOf('printing').state.ams.units;
  f.state.ams.external = { slot: 254, empty: false, material: 'TPU', name: 'TPU 95A', colour: '#101010', remain: null };
  f.state.ams.active = 254;
  const trays = printerView(f, T, CFG).ams.trays;
  assert.deepEqual([trays[4].label, trays[4].remain, trays[4].active, trays[4].ink], ['EXT', 'FEEDING', true, '#f6e3c5']);
  assert.equal(trays[1].active, false);
});

test('historySeries: one heater out of the service\'s rows, gaps dropped; inkOn picks the readable ink', () => {
  const h = { series: ['nozzle', 'bed', 'chamber'], samples: [[10, 200, 60, 40], [20, null, 61, 41], [30, 210, 62, null]] };
  assert.deepEqual(historySeries(h, 'nozzle'), [[10, 200], [30, 210]]);
  assert.deepEqual(historySeries(h, 'chamber'), [[10, 40], [20, 41]]);
  assert.deepEqual(historySeries(null, 'bed'), []);
  assert.deepEqual(historySeries({ series: ['nozzle', 'bed', 'chamber'], samples: [[10, 1, 2, 3]] }, 'part'), [], 'an older service: no fan history');
  assert.equal(inkOn('#f4f1e8'), '#000');
  assert.equal(inkOn('#30343b'), '#f6e3c5');
});

test('coolingMinutes: Newton\'s cooling fitted to the falling tail; null until there is enough of it; 0 once there', () => {
  const C = CFG.COOL, k = 0.001;
  const curve = (from, seconds, step = 10) => Array.from({ length: seconds / step + 1 }, (_, i) => [i * step, C.ambient + (from - C.ambient) * Math.exp(-k * i * step)]);
  const s = curve(70, 600);
  const want = Math.log((s.at(-1)[1] - C.ambient) / (C.target - C.ambient)) / k / 60;
  assert.ok(Math.abs(coolingMinutes(s, C) - want) < 0.01, 'an exact curve is recovered');
  const held = [...Array.from({ length: 30 }, (_, i) => [-300 + i * 10, 70]), ...s.slice(1)]; // held at 70, then released
  assert.ok(Math.abs(coolingMinutes(held, C) - want) < 0.5, 'only the last windowSeconds of the fall are fitted');
  const whole = s.map(([t, v]) => [t, Math.round(v)]); // the printer reports whole degrees
  assert.ok(Math.abs(coolingMinutes(whole, C) - want) < 3, 'whole-degree readings still land close');
  assert.equal(coolingMinutes(curve(70, 60), C), null, 'a minute of cooling is too little');
  assert.equal(coolingMinutes([[0, 50], [200, 50], [400, 50]], C), null, 'not falling');
  assert.equal(coolingMinutes([[0, 60], [150, 55], [300, 62]], C), null, 'rising again: the tail starts over');
  assert.equal(coolingMinutes([[0, 31], [300, 29.5]], C), 0);
  assert.equal(coolingMinutes([], C), null);
});

test('a finished job counts the plate down to 30 °C', () => {
  const f = feedOf('finish'); // the mock: 15 minutes of cooling, 44 °C now
  const v = printerView(f, T, CFG);
  assert.equal(v.status.word, 'COMPLETE');
  assert.equal(v.job.times[0].label, 'BED 30 °C IN');
  assert.match(v.job.times[0].value, /^1[4-6] MIN$/);
  assert.equal(v.job.times[1].label, 'BED 30 °C AT');
  assert.match(v.job.times[1].value, /^14:1[4-6]$/);

  const early = feedOf('finish'); early.history = { series: ['nozzle', 'bed', 'chamber'], samples: [[T - 20, 249, 80, 48], [T - 10, 240, 79, 48]] };
  early.state.temps.bed.now = 79;
  assert.deepEqual(printerView(early, T, CFG).job.times, [{ label: 'BED 30 °C IN', value: 'ESTIMATING' }, { label: 'BED 30 °C AT', value: '—' }]);
  early.history = null;
  assert.equal(printerView(early, T, CFG).job.times[0].value, 'ESTIMATING', 'no history yet');

  const cool = feedOf('finish'); cool.state.temps.bed.now = 29;
  assert.deepEqual(printerView(cool, T, CFG).job.times, [{ label: 'BED UNDER 30 °C', value: 'COOL' }, { label: 'FINISH', value: '—' }]);

  const reheating = feedOf('finish'); reheating.state.temps.bed.target = 60;
  assert.equal(printerView(reheating, T, CFG).job.times[0].label, 'REMAINING', 'the heater is on again: no countdown');
});

// ---- the job's plan: the bar as a heat map of its layers
// five layers of 4, 1.5, 0.5, 1 and 1.5 minutes after 2 of getting ready; the countdown starts at 10
const PLAN = { first: 10, starts: [2, 6, 7.5, 8, 9, 10.5], slowness: [1, 0.53, 0, 0.33, 0.53] };
const HEAT = { slow: '#e04038', mid: '#f6bc32', fast: '#30b256', prep: '#566074', track: '#1d1a28', ahead: 0.36, rule: 12, tick: 3, every: 20, pad: 6, gap: 6, grid: 0.5 };
const near = (a, b, why) => assert.ok(Math.abs(a - b) < 1e-9, `${why ?? ''} ${a} ≠ ${b}`);

test('layerMinutes and pace: how long the layer being printed is planned to take', () => {
  assert.equal(layerMinutes(PLAN, 1), 4);
  assert.equal(layerMinutes(PLAN, 3), 0.5);
  assert.equal(layerMinutes(PLAN, 0), null);
  assert.equal(layerMinutes(PLAN, 6), null, 'past the last layer');
  assert.equal(layerMinutes(PLAN, null), null);
  assert.equal(layerMinutes(null, 1), null);
  assert.equal(pace(0.283), '17 S');
  assert.equal(pace(1.4), '84 S');
  assert.equal(pace(4.6), '5 MIN');
  assert.equal(pace(18.85), '19 MIN');
});

test('planPosition: by the countdown, kept inside the layer the printer reports', () => {
  const end = 10.5;
  assert.equal(planPosition(PLAN, 10, 0), 0);
  near(planPosition(PLAN, 6, 1), 4 / end, 'by the countdown, inside its layer');
  near(planPosition(PLAN, 9, 1), 2 / end, 'running behind: still in the layer it reports');
  near(planPosition(PLAN, 1, 1), 6 / end, 'running ahead: the same');
  near(planPosition(PLAN, 5, 0), 2 / end, 'not yet printing: no further than the first layer');
  near(planPosition(PLAN, 0, 5), 10 / end);
  assert.equal(planPosition(PLAN, null, 3), null, 'no countdown from the printer');
  near(planPosition(PLAN, 6, null), 4 / end);
  near(planPosition(PLAN, 0, 9), 10 / end, 'a layer the plan does not have: the countdown alone');
  assert.equal(planPosition(PLAN, -5, null), 1, 'never past the end');
  assert.equal(planPosition(PLAN, 99, null), 0, '…or before the start');
});

test('heatColour: green for a quick layer, through amber, to red for a slow one', () => {
  assert.equal(heatColour(0, HEAT), HEAT.fast);
  assert.equal(heatColour(0.5, HEAT), HEAT.mid);
  assert.equal(heatColour(1, HEAT), HEAT.slow);
  assert.equal(heatColour(0.75, HEAT), blend(HEAT.mid, HEAT.slow, 0.5));
  assert.equal(blend('#000000', '#ffffff', 0.5), '#808080');
});

test('heatBar: the layers along the job\'s time, the wide ones ruled off and numbered, the narrow ones ticked', () => {
  const measure = (t) => t.length * 8;
  const bar = heatBar(PLAN, 210, HEAT, measure); // 20 px a minute
  assert.deepEqual(bar.prep, { x1: 40, label: true }, 'two minutes of getting ready: PREP fits in 40 px');
  assert.deepEqual(bar.spans.map((s) => [s.x0, s.x1]), [[40, 120], [120, 150], [150, 160], [160, 180], [180, 210]]);
  assert.deepEqual(bar.spans.map((s) => s.colour), PLAN.slowness.map((v) => heatColour(v, HEAT)));
  assert.deepEqual(bar.rules, [{ x: 40, tall: true }, { x: 120, tall: true }, { x: 150, tall: false }, { x: 160, tall: true }, { x: 180, tall: true }]);
  assert.deepEqual(bar.labels, [{ x: 80, text: '1', raised: false }, { x: 135, text: '2', raised: false }, { x: 170, text: '4', raised: false }, { x: 195, text: '5', raised: false }],
    'layer 3 is 10 px: too narrow for a number');
  assert.equal(heatBar(PLAN, 100, HEAT, measure).prep.label, false, '19 px of getting ready: no room for the word');
});

test('heatBar: crowded layers — only what a pixel can show, every twentieth numbered where there is room', () => {
  // a slow first layer, then 199 quick ones of 0.1 minutes: 1 px each on a 300 px bar
  const starts = [0, 100], slowness = [1];
  for (let n = 2; n <= 200; n++) { starts.push(100 + (n - 1) * 0.5); slowness.push(0); }
  const crowded = { first: starts.at(-1) - 0.5, starts, slowness };
  const bar = heatBar(crowded, 398, HEAT, (t) => t.length * 8); // 2 px a minute: the quick layers are 1 px
  assert.equal(bar.rules.length, 0, 'no rule before the first layer, none between layers under tick px');
  // twenty layers are 20 px here and a number wants 28: every other twentieth, and none run into the bar's end
  assert.deepEqual(bar.labels.map((l) => l.text), ['1', '20', '60', '100', '140']);
  assert.ok(bar.labels.slice(1).every((l) => l.raised), 'the crowded ones sit clear of the ticks');
  assert.deepEqual(heatBar(crowded, 796, HEAT, (t) => t.length * 8).labels.map((l) => l.text), ['1', '20', '40', '60', '80', '100', '120', '140', '160', '180'],
    'twice the room: every twentieth, but for the 200th at the very end');
  const fine = heatBar(crowded, 60, HEAT, (t) => t.length * 8); // 0.3 px a minute
  assert.ok(fine.spans.length < 80 && fine.spans.every((s) => s.x1 > s.x0), 'layers too thin to show are left out');
  assert.ok(fine.spans.every((s) => Number.isInteger(s.x0 / HEAT.grid)), 'on the half-pixel grid');
});

test('printerView with a plan: the bar and the layer\'s pace; the plan counts only for the job the printer names', () => {
  const v = printerView(withPlan('printing'), T, CFG);
  assert.equal(v.job.pace, '31 S EACH');
  const mockPlan = mockPrinter('printing', T).plan;
  assert.equal(v.job.bar.plan, mockPlan);
  assert.equal(v.job.bar.done, false);
  near(mockPlan.starts[119], 69.4, 'the mock: layer 120 starts 69.4 minutes in');
  near(v.job.bar.along, 69.4 / mockPlan.starts.at(-1), '95 of the countdown\'s minutes left: the start of layer 120');
  const other = withPlan('printing'); other.plan = { ...other.plan, job: 'another_job.gcode.3mf' };
  assert.equal(printerView(other, T, CFG).job.bar, null, 'another job\'s plan is not drawn');
  assert.equal(printerView(other, T, CFG).job.pace, '');
  const done = printerView(withPlan('finish'), T, CFG);
  assert.deepEqual([done.job.bar.along, done.job.bar.done, done.job.pace], [1, true, ''], 'over: the whole bar, no line at now, no pace');
  assert.deepEqual(done.planFor, { job: 'enclosure_lid_v3.gcode.3mf', printing: false });
  const failed = printerView(withPlan('failed'), T, CFG);
  assert.ok(failed.job.bar.along > 0.6 && failed.job.bar.along < 1 && !failed.job.bar.done, 'failed: where it stopped, by its layer');
  const idle = printerView(withPlan('idle'), T, CFG);
  assert.equal(idle.job.bar, null); assert.equal(idle.planFor, null, 'standing idle: no job to ask a plan for');
  assert.equal(printerView(feedOf('printing', 60), T, CFG).planFor, null, 'no link: nothing asked');
  const noCountdown = withPlan('printing'); noCountdown.state.job.remaining = null;
  assert.equal(printerView(noCountdown, T, CFG).job.bar.along, 0.42, 'no countdown: the printer\'s percentage places the line');
});

test('printing (RUNNING): the title says so, the status block makes way for the settings, the stage moves to LAYER\'s note', () => {
  const v = printerView(withPlan('printing'), T, CFG);
  assert.equal(v.titled, true);
  assert.equal(v.title, 'PRINTING');
  assert.deepEqual(v.settings, {
    process: { value: 'PETG CASE 0.16MM V13', note: 'PER-OBJECT SETTINGS' }, filament: { value: '94 G', note: '' },
    cells: [{ id: 'layer-height', label: 'LAYER HEIGHT', value: '0.16 MM', note: '' }, { id: 'walls', label: 'WALLS', value: '3', note: '' },
      { id: 'infill', label: 'INFILL', value: '15%', note: 'GYROID' }, { id: 'support', label: 'SUPPORT', value: 'NONE', note: '' }],
  });
  const heating = withPlan('printing'); heating.state.job.stage = 7;
  assert.equal(printerView(heating, T, CFG).job.stage, 'HEATING NOZZLE', 'what the printer is doing within the job: LAYER\'s note');
  assert.equal(printerView(withPlan('printing'), T, CFG).job.stage, '', 'plain printing says nothing');
  for (const kind of ['paused', 'failed', 'idle']) {
    const w = printerView(withPlan(kind), T, CFG);
    assert.deepEqual([w.titled, w.title, w.settings, w.job.stage], [false, 'PRINTER', null, ''], `${kind}: the status block, as before`);
  }
  const preparing = withPlan('printing'); preparing.state.job.state = 'PREPARE';
  assert.equal(printerView(preparing, T, CFG).titled, false, 'getting ready: still the status block');
  const silent = printerView(withPlan('printing'), T + 60, CFG);
  assert.deepEqual([silent.titled, silent.title, silent.settings], [false, 'PRINTER', null], 'no link: fail closed to the status block');
  const other = withPlan('printing'); other.settings = { ...other.settings, job: 'another_job.gcode.3mf' };
  assert.equal(printerView(other, T, CFG).settings.process.value, '—', 'another job\'s settings are not shown');
  assert.ok(printerView({ ...withPlan('printing'), settings: null }, T, CFG).settings.cells.every((c) => c.value === '—'), 'none: dashes');
});

test('printed (FINISH): PRINTED, and the settings stay up in the status block\'s room; no stage', () => {
  const v = printerView(withPlan('finish'), T, CFG);
  assert.deepEqual([v.titled, v.title, v.job.stage], [true, 'PRINTED', '']);
  assert.equal(v.settings.process.value, 'PETG CASE 0.16MM V13');
  assert.equal(v.status.word, 'COMPLETE', 'the word is still worked out (the block is only hidden)');
  const other = withPlan('finish'); other.settings = { ...other.settings, job: 'another_job.gcode.3mf' };
  assert.equal(printerView(other, T, CFG).settings.process.value, '—', 'another job\'s settings are not shown');
  const off = withPlan('finish'); off.state.online = false;
  assert.deepEqual([printerView(off, T, CFG).titled, printerView(off, T, CFG).title], [false, 'PRINTER'], 'the printer gone quiet: the status block');
});

test('settingsView: units, notes, the objects\' own settings, supports', () => {
  const v = settingsView({ preset: '0.16mm High Quality @BBL H2S', edited: true, objects: { layer_height: ['0.12', '0.08'], wall_loops: ['4'], enable_support: ['1'] },
    layer: 0.2, walls: 2, infill: 15, pattern: 'adaptivecubic', support: 'tree(auto)', weight: 136.74 }, CFG.SETTINGS);
  assert.deepEqual(v.process, { value: '0.16MM HIGH QUALITY @BBL H2S', note: 'UNSAVED EDITS · PER-OBJECT SETTINGS' });
  assert.equal(v.filament.value, '137 G');
  assert.deepEqual(v.cells.map((c) => [c.value, c.note]), [['0.20 MM', 'OBJECTS 0.12 · 0.08'], ['2', 'OBJECTS 4'], ['15%', 'ADAPTIVE CUBIC'], ['TREE', 'OBJECTS ON']]);
  const plain = settingsView({ preset: 'PETG Case v1', edited: false, objects: {}, layer: 0.16, walls: 3, infill: 100, pattern: 'zigzag', support: 'normal(manual)', weight: 3.2 }, CFG.SETTINGS);
  assert.deepEqual(plain.process, { value: 'PETG CASE V1', note: '' });
  assert.deepEqual(plain.cells.map((c) => [c.value, c.note]), [['0.16 MM', ''], ['3', ''], ['100%', 'ZIGZAG'], ['NORMAL', 'MANUAL']], 'an unmapped pattern as Studio names it');
  const sparse = settingsView({ preset: null, edited: false, objects: {}, layer: null, walls: null, infill: null, pattern: null, support: 'on', weight: null }, CFG.SETTINGS);
  assert.deepEqual([sparse.process.value, sparse.filament.value, ...sparse.cells.map((c) => c.value)], ['—', '—', '—', '—', '—', 'ON'], 'what the file did not say: dashes');
});

test('settingsChips: the figure, then what it is; the pattern names the infill; no supports reads NO SUPPORT', () => {
  const plain = settingsView({ preset: 'PETG Case v1', edited: false, objects: {}, layer: 0.16, walls: 3, infill: 15, pattern: 'gyroid', support: null, weight: 94.4 }, CFG.SETTINGS);
  assert.deepEqual(settingsChips(plain).map((c) => [c.value, c.small]),
    [['0.16 MM', 'LAYERS'], ['3', 'WALLS'], ['15%', 'GYROID'], ['NO', 'SUPPORT'], ['94 G', 'FILAMENT']]);
  const objects = settingsView({ preset: 'x', edited: false, objects: { layer_height: ['0.12'], sparse_infill_density: ['40%'] },
    layer: 0.2, walls: 2, infill: 15, pattern: 'gyroid', support: 'tree(auto)', weight: 10 }, CFG.SETTINGS);
  const chips = settingsChips(objects);
  assert.equal(chips[0].small, 'LAYERS · OBJECTS 0.12');
  assert.ok(chips[2].small.startsWith('INFILL · OBJECTS'), chips[2].small);
  assert.deepEqual([chips[3].value, chips[3].small], ['TREE', 'SUPPORT · AUTO']);
  assert.ok(settingsChips(settingsView(null, CFG.SETTINGS)).every((c) => c.value === '—'), 'nothing known: dashes');
});

test('machineChips: speed, nozzle, the worst fault in its level (NO FAULTS ok); dashes with no link', () => {
  const v = { live: true, job: { speed: 'STANDARD' }, nozzle: { value: '0.4 MM', note: 'HARDENED STEEL' }, faults: [] };
  assert.deepEqual(machineChips(v), [{ value: 'STANDARD', small: 'SPEED' }, { value: '0.4 MM', small: 'HARDENED STEEL' }, { value: 'NO FAULTS', small: '', level: 'ok' }]);
  const one = machineChips({ ...v, faults: [{ word: 'SERIOUS', code: '0700-2100-0002-0001', level: 'alarm' }] })[2];
  assert.deepEqual(one, { value: 'SERIOUS', small: '0700-2100-0002-0001', level: 'alarm' });
  const two = machineChips({ ...v, faults: [{ word: 'NOTICE', code: 'a', level: 'warn' }, { word: 'NOTICE', code: 'b', level: 'warn' }] })[2];
  assert.equal(two.small, '2 FAULTS');
  assert.deepEqual(machineChips({ live: false, faults: [] }).map((c) => c.value), ['—', '—', '—']);
  assert.equal(machineChips({ ...v, nozzle: null })[1].value, '—');
});

test('usedBy and reachedAt: a filament\'s grams along the plan, and when they reach a figure', () => {
  const starts = [2, 6, 10], grams = [1, 5, 13]; // 1 g in the preparation, 4 g in layer 1, 8 g in layer 2
  near(usedBy(starts, grams, 0), 0); near(usedBy(starts, grams, 1), 0.5); near(usedBy(starts, grams, 4), 3); near(usedBy(starts, grams, 8), 9);
  near(usedBy(starts, grams, 99), 13);
  assert.deepEqual(reachedAt(starts, grams, 9, 0), { minute: 8, layer: 2 });
  assert.deepEqual(reachedAt(starts, grams, 0.5, 0), { minute: 1, layer: 0 }, 'in the preparation');
  assert.deepEqual(reachedAt(starts, grams, 3, 5), { minute: 5, layer: 1 }, 'never before now');
  assert.equal(reachedAt(starts, grams, 14, 0), null, 'the job never uses that much');
});

test('spoolForecast: each spool the job feeds from, against what the AMS says is left', () => {
  const plan = { starts: [0, 10, 20], filament: [{ filament: 0, grams: [0, 50, 100] }, { filament: 1, grams: [0, 20, 20] }] };
  const trays = (a, b) => ({ units: [{ trays: [{ slot: 0, grams: a }, { slot: 1, grams: b }, { slot: 2, empty: true }] }], mapping: [0, 1], active: 0 });
  const f = spoolForecast(plan, trays(200, 30), 5, CFG.SPOOLS); // 5 minutes in: 75 g of T0 and 10 g of T1 still to use
  assert.deepEqual(f.get(0), { need: 75, left: 200, level: 'ok', out: null });
  assert.deepEqual(f.get(1), { need: 10, left: 30, level: 'ok', out: null });
  assert.equal(spoolForecast(plan, trays(84, 30), 5, CFG.SPOOLS).get(0).level, 'tight', '9 g to spare: under 15 g');
  assert.deepEqual(spoolForecast(plan, trays(40, 30), 5, CFG.SPOOLS).get(0), { need: 75, left: 40, level: 'short', out: { minute: 13, layer: 2 } },
    '25 g used by minute 5, so out at 65 g: 3 minutes into layer 2');
  assert.equal(spoolForecast(plan, trays(null, 30), 5, CFG.SPOOLS).get(0).level, null, 'a spool the AMS cannot weigh: no verdict');
  assert.equal(spoolForecast(plan, trays(200, 30), 15, CFG.SPOOLS).has(1), false, 'T1 is done with');
  const shared = spoolForecast(plan, { ...trays(200, 30), mapping: [0, 0] }, 5, CFG.SPOOLS);
  assert.deepEqual([...shared.keys()], [0]); assert.equal(shared.get(0).need, 85, 'two filaments on one spool: their needs add up');
  assert.equal(spoolForecast(plan, { ...trays(200, 30), mapping: [] }, 5, CFG.SPOOLS).size, 0, 'unmapped: no telling which spool');
  const one = { starts: plan.starts, filament: [plan.filament[0]] };
  assert.deepEqual([...spoolForecast(one, { ...trays(200, 30), mapping: [] }, 5, CFG.SPOOLS).keys()], [0], 'one filament: the slot feeding');
  assert.equal(spoolForecast({ starts: plan.starts }, trays(1, 1), 5, CFG.SPOOLS).size, 0, 'an older plan service: no figures, no forecast');
});

test('printerView: a spool the job uses says what it needs; one that runs out says when, in red, and on the bar', () => {
  const v = printerView(withPlan('printing'), T, CFG);
  assert.deepEqual(v.ams.trays.map((t) => [t.label, t.remain, t.level]), [['1', '80% LEFT', ''], ['2', 'NEEDS 57 G', ''], ['3', '43% LEFT', ''], ['HT1', '', '']]);
  assert.deepEqual(v.job.bar.outs, []);
  const r = printerView(withPlan('runout'), T, CFG);
  assert.equal(r.ams.trays[1].level, 'alarm');
  // 34 g left of 57 g needed: out 34 / 0.6 plan minutes on, 56.7 of the plan's 95.5 still to go — at the countdown's
  // 95 minutes' pace, 56.4 minutes after 14:00
  assert.equal(r.ams.trays[1].remain, 'RUNS OUT 14:56');
  assert.equal(r.job.bar.outs.length, 1);
  assert.ok(Math.abs(r.job.bar.outs[0] - (69.4 + 34 / 0.6) / mockPrinter('runout', T).plan.starts.at(-1)) < 1e-5, 'its place on the bar (the mock\'s grams are to 0.01 g)');
  const low = withPlan('runout'); low.state.ams.units[0].trays[1].grams = 62;
  assert.deepEqual([printerView(low, T, CFG).ams.trays[1].remain, printerView(low, T, CFG).ams.trays[1].level], ['5 G SPARE', 'warn']);
  const done = printerView(withPlan('finish'), T, CFG);
  assert.equal(done.ams.trays[1].remain, '64% LEFT', 'over: no forecast');
});

console.log(`${n} tests passed`);
