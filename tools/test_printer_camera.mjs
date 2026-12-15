#!/usr/bin/env node
// Unit tests for web/printer-camera.js — plain node asserts:  node tools/test_printer_camera.mjs
import assert from 'node:assert/strict';
import { rotation, cameraPose, project, plateDrop, jobBox, pictureView, wallMesh, dimensions } from '../web/printer-camera.js';
import { mockToolpath } from '../web/printer-mock.js';
import { CAMERA } from '../web/printer.js';

let n = 0;
const test = (name, fn) => { fn(); n++; console.log('ok', name); };
const near = (a, b, eps, msg) => assert.ok(Math.abs(a - b) <= eps, `${msg ?? ''} ${a} ≉ ${b}`);

test('rotation: a quarter turn about z takes x to y, and every rotation is orthonormal', () => {
  const R = rotation([0, 0, Math.PI / 2]);
  near(R[0] * 1, 0, 1e-12); near(R[3] * 1, 1, 1e-12); near(R[6], 0, 1e-12);
  const Q = rotation([-1.9, 0.6, -0.5]);
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) {
    const dot = Q[i * 3] * Q[j * 3] + Q[i * 3 + 1] * Q[j * 3 + 1] + Q[i * 3 + 2] * Q[j * 3 + 2];
    near(dot, i === j ? 1 : 0, 1e-12);
  }
});

test('cameraPose: the eye is where the camera is (it projects nowhere, a point ahead projects to the centre)', () => {
  const cam = { size: [1680, 1080], f: [600, 600], c: [840, 540], k: [0, 0, 0, 0], r: [0, 0, 0], t: [-10, -20, 30] };
  const pose = cameraPose(cam);
  assert.deepEqual(pose.eye.map((v) => Math.round(v)), [10, 20, -30]);
  assert.deepEqual(project(cam, pose, [10, 20, 100]), [840, 540]);
  assert.equal(project(cam, pose, [10, 20, -40]), null); // behind it
});

test('project: as the fit tool projects (tools/printer_camera_fit.py), fisheye terms and all', () => {
  const cam = { size: [1680, 1080], f: [610, 600], c: [850, 530], k: [0.05, -0.01, 0, 0], r: [-1.9, 0.6, -0.5], t: [-60, 40, 260] };
  const pose = cameraPose(cam);
  const python = [[973.0357693156191, 49.62274747930138], [707.3612414496079, 335.4693247753471], [1371.183385047071, 75.4043602506137]];
  [[170, 160, -20], [65, 138, 0], [300, 150, 50]].forEach((p, i) => {
    const [u, v] = project(cam, pose, p);
    near(u, python[i][0], 1e-6, 'u'); near(v, python[i][1], 1e-6, 'v');
  });
});

test('plateDrop: the top of the layer being printed; none before the first or past the last', () => {
  const tp = { layers: [0.2, 0.4, 0.56] };
  assert.equal(plateDrop(tp, 1), 0.2);
  assert.equal(plateDrop(tp, 3), 0.56);
  assert.equal(plateDrop(tp, 0), null);
  assert.equal(plateDrop(tp, 4), null);
  assert.equal(plateDrop(null, 1), null);
});

test('plateDrop past the last layer: where the end g-code has lowered the plate, by the heaters it has turned off', () => {
  const tp = { layers: [0.2, 0.4, 42], finish: [{ heater: 'bed', z: 52 }, { heater: 'nozzle', z: 119 }] };
  assert.equal(plateDrop(tp, 3, []), 42);                 // still printing the last layer
  assert.equal(plateDrop(tp, 3, ['bed']), 52);            // 10 mm down, the bed off
  assert.equal(plateDrop(tp, 3, ['bed', 'nozzle']), 119); // the nozzle off and the plate lowered for the purge
  assert.equal(plateDrop(tp, 2, ['bed', 'nozzle']), 0.4); // a heater off mid-job says nothing
  assert.equal(plateDrop({ layers: [0.2, 42] }, 2, ['bed', 'nozzle']), 42); // a toolpath service without `finish`
});

// looking level along +y from 100 mm in front of the plate at the nozzle's height: z up is the picture's up
const level = { size: [1680, 1080], f: [500, 500], c: [840, 540], k: [0, 0, 0, 0], r: [Math.PI / 2, 0, 0], t: [0, 0, 0] };
const levelPose = cameraPose(level);

test('pictureView unzoomed: down until the job\'s top clears the margin, never up, capped; less as the plate drops', () => {
  const cam = level, pose = levelPose;
  near(project(cam, pose, [0, 100, 10])[1], 540 - 500 * Math.atan(0.1), 1e-9, 'up is up'); // the fisheye's θd = θ with no k
  const tp = { bounds: [-10, 100, 0, 10, 120, 80] };
  const cfg = { margin: 40, maxShift: 0.6, fill: 0.6, maxZoom: 1 };
  const tall = { bounds: [-10, 100, 0, 10, 120, 200] };
  assert.deepEqual(pictureView(cam, pose, tall, 10, { ...cfg, maxShift: 0.02 }), { zoom: 1, x: 0, y: 0.02 * 1080 }); // capped
  const late = pictureView(cam, pose, tp, 60, cfg);    // 20 mm up, 100 mm off: v = 540 − 500·atan 0.2 ≈ 441 → clear
  assert.deepEqual(late, { zoom: 1, x: 0, y: 0 });
  const mid = pictureView(cam, pose, tall, 10, cfg);   // the top 190 mm up, its nearest edge 100 mm off: v ≈ −3
  near(mid.y, 40 - (540 - 500 * Math.atan(1.9)), 1e-9);
});

test('jobBox: the job\'s corners through the lens; none when it is all behind the camera', () => {
  const [u0, v0, u1, v1] = jobBox(level, levelPose, { bounds: [-10, 100, 0, 10, 120, 20] }, 20); // the top at the eye's height
  near(u0, 840 - 500 * Math.atan(0.1), 1e-9); near(u1, 840 + 500 * Math.atan(0.1), 1e-9); // widest at the near face
  near(v0, 540, 1e-9); near(v1, 540 + 500 * Math.atan(0.2), 1e-9); // the foot 20 mm down, 100 mm off
  assert.equal(jobBox(level, levelPose, { bounds: [-10, -120, 0, 10, -100, 20] }, 0), null);
});

test('pictureView zoomed: a small job fills `fill` of the box, centred, capped at maxZoom, the picture still covering the box', () => {
  const cfg = { margin: 40, maxShift: 0.6, fill: 0.6, maxZoom: 3 };
  const small = { bounds: [-40, 100, 0, 40, 140, 40] }, drop = 50; // 80 × 40 × 40 mm, its top 10 mm under the eye
  const [u0, v0, u1, v1] = jobBox(level, levelPose, small, drop);
  const view = pictureView(level, levelPose, small, drop, cfg);
  near(view.zoom, Math.min(0.6 * 1680 / (u1 - u0), 0.6 * 1080 / (v1 - v0)), 1e-9);
  assert.ok(view.zoom > 1 && view.zoom < 3);
  const shown = (u, v) => [view.zoom * u + view.x, view.zoom * v + view.y];
  const [cu, cv] = shown((u0 + u1) / 2, (v0 + v1) / 2);
  near(cu, 840, 1e-9); near(cv, 540, 1e-9); // centred
  const tiny = { bounds: [-1, 100, 0, 1, 102, 2] };
  assert.equal(pictureView(level, levelPose, tiny, 12, cfg).zoom, 3); // capped: past it the camera's pixels only blur
  // off to the side: the picture's edge stays at the box's edge rather than showing black beyond it
  const side = { bounds: [-300, 100, 0, -250, 120, 20] };
  const sv = pictureView(level, levelPose, side, drop, cfg);
  assert.ok(sv.zoom > 1);
  assert.equal(sv.x, 0);
  const low = pictureView(level, levelPose, small, 140, cfg); // the plate far down: the foot of the picture at the box's foot
  near(low.y, 1080 * (1 - low.zoom), 1e-9);
});

test('pictureView zoomed: a small job reaching above the picture is moved down, its top `margin` clear', () => {
  const cfg = { margin: 40, maxShift: 0.6, fill: 0.6, maxZoom: 3 };
  const narrowTall = { bounds: [-5, 100, 0, 5, 110, 250] }, drop = 5; // the top 245 mm up, 100 mm off: above the picture
  const view = pictureView(level, levelPose, narrowTall, drop, cfg);
  const [, v0] = jobBox(level, levelPose, narrowTall, drop);
  assert.ok(v0 < 0 && view.y > 0 && view.zoom > 1);
  near(view.zoom * v0 + view.y, 40, 1e-9);
});

test('wallMesh: a quad per edge per band, long edges split, facings square to the wall', () => {
  const tp = { quantum: 100, bands: [{ z0: 0, z1: 1, loops: [[0, 0, 1000, 0, 1000, 1000, 0, 1000, 0, 0]] }] };
  const m = wallMesh(tp, 4); // 10 mm edges → 3 pieces each: 13 points, closed
  assert.equal(m.count, 13 * 2);
  assert.equal(m.index.length, 12 * 6);
  assert.deepEqual([...m.position.slice(0, 6)], [0, 0, 0, 0, 0, 1]);
  // halfway along the first edge (along +x) the facing is level and square to it
  assert.deepEqual([...m.normal.slice(2 * 2, 2 * 2 + 2)].map((v) => Math.round(v * 1e6) / 1e6), [0, -1]);
  const mock = wallMesh(mockToolpath());
  assert.ok(mock.count > 0 && mock.index.length % 3 === 0 && Math.max(...mock.index) < mock.count);
});

test('dimensions: width and depth out from the sides nearest the camera, height up the far corner, through the lens', () => {
  const pose = cameraPose(CAMERA), tp = mockToolpath(), opts = { gap: 8, tick: 5, steps: 16 };
  assert.deepEqual(tp.size, [90, 60, 57.2]);
  const d = dimensions(CAMERA, pose, tp, 24, opts);
  assert.deepEqual(d.map((l) => [l.axis, l.mm]), [['x', 90], ['y', 60], ['z', 57.2]]);
  const [x0, y0, , x1, y1, z1] = tp.bounds, zb = -24;
  assert.ok(pose.eye[0] < x0 && pose.eye[1] < y0, 'the camera is in front of the job and to its left: its nearest corner is (x0, y0)');
  const at = (p) => project(CAMERA, pose, p);
  assert.deepEqual(d[0].line[0], at([x0, y0 - 8, zb])); assert.deepEqual(d[0].line.at(-1), at([x1, y0 - 8, zb]));
  assert.deepEqual(d[1].line[0], at([x0 - 8, y0, zb])); assert.deepEqual(d[1].line.at(-1), at([x0 - 8, y1, zb]));
  assert.deepEqual(d[2].line[0], at([x1 + 8, y0 - 8, zb])); assert.deepEqual(d[2].line.at(-1), at([x1 + 8, y0 - 8, z1 - 24]));
  assert.equal(d[0].line.length, 17); assert.deepEqual(d[0].mid, d[0].line[8]);
  assert.deepEqual(d[0].ticks[0], [at([x0, y0 - 10.5, zb]), at([x0, y0 - 5.5, zb])], 'a tick across each end');
  assert.deepEqual(d[0].line[4], at([x0 + (x1 - x0) / 4, y0 - 8, zb]), 'each point through the lens: the line bends as the edge does');
  assert.deepEqual(dimensions(CAMERA, pose, { ...tp, size: undefined }, 24, opts), [], 'an older plan service: no size, no lines');
});

console.log(`${n} printer camera tests passed`);
