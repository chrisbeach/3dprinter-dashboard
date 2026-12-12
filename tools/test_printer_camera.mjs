#!/usr/bin/env node
// Unit tests for web/printer-camera.js — plain node asserts:  node tools/test_printer_camera.mjs
import assert from 'node:assert/strict';
import { rotation, cameraPose, project, plateDrop, pictureShift, wallMesh } from '../web/printer-camera.js';
import { mockToolpath } from '../web/printer-mock.js';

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

test('pictureShift: down until the job\'s top clears the margin, never up, capped; less as the plate drops', () => {
  // looking level along +y from 100 mm in front of the plate at the nozzle's height: z up is the picture's up
  const cam = { size: [1680, 1080], f: [500, 500], c: [840, 540], k: [0, 0, 0, 0], r: [Math.PI / 2, 0, 0], t: [0, 0, 0] };
  const pose = cameraPose(cam);
  near(project(cam, pose, [0, 100, 10])[1], 540 - 500 * Math.atan(0.1), 1e-9, 'up is up'); // the fisheye's θd = θ with no k
  const tp = { bounds: [-10, 100, 0, 10, 120, 80] };
  const cfg = { margin: 40, maxShift: 0.6 };
  const tall = { bounds: [-10, 100, 0, 10, 120, 200] };
  assert.equal(pictureShift(cam, pose, tall, 10, { margin: 40, maxShift: 0.02 }), 0.02 * 1080); // capped
  const late = pictureShift(cam, pose, tp, 60, cfg);    // 20 mm up, 100 mm off: v = 540 − 500·atan 0.2 ≈ 441 → clear
  assert.equal(late, 0);
  const mid = pictureShift(cam, pose, tall, 10, cfg);   // the top 190 mm up, its nearest edge 100 mm off: v ≈ −3
  near(mid, 40 - (540 - 500 * Math.atan(1.9)), 1e-9);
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

console.log(`${n} printer camera tests passed`);
