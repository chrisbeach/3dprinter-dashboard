#!/usr/bin/env node
// Unit tests for web/printer-camera.js — plain node asserts:  node tools/test_printer_camera.mjs
import assert from 'node:assert/strict';
import { rotation, cameraPose, project, plateDrop, jobBox, framedBox, isTall, pictureView, wallMesh, dimensions } from '../web/printer-camera.js';
import { mockToolpath } from '../web/printer-mock.js';
import { CAMERA, OVERLAY } from '../web/printer.js';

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

test('jobBox: the job\'s corners through the lens; none when it is all behind the camera', () => {
  const [u0, v0, u1, v1] = jobBox(level, levelPose, { bounds: [-10, 100, 0, 10, 120, 20] }, 20); // the top at the eye's height
  near(u0, 840 - 500 * Math.atan(0.1), 1e-9); near(u1, 840 + 500 * Math.atan(0.1), 1e-9); // widest at the near face
  near(v0, 540, 1e-9); near(v1, 540 + 500 * Math.atan(0.2), 1e-9); // the foot 20 mm down, 100 mm off
  assert.equal(jobBox(level, levelPose, { bounds: [-10, -120, 0, 10, -100, 20] }, 0), null);
});

const DIMS = { gap: 8, tick: 5 }, WHOLE_BOX = [0, 0, 1680, 1080];
const shownBox = (box, v) => [v.zoom * box[0] + v.x, v.zoom * box[1] + v.y, v.zoom * box[2] + v.x, v.zoom * box[3] + v.y];

test('framedBox: the job with its dimension lines; the job alone when its size is not known', () => {
  const pose = cameraPose(CAMERA), tp = mockToolpath(), job = jobBox(CAMERA, pose, tp, 24), all = framedBox(CAMERA, pose, tp, 24, DIMS);
  assert.ok(all[0] < job[0] && all[2] > job[2] && all[3] > job[3], 'the lines stand out from its sides and foot');
  for (const [u, v] of dimensions(CAMERA, pose, tp, 24, DIMS).flatMap((d) => [...d.line, ...d.ticks.flat()])) {
    assert.ok(u >= all[0] && u <= all[2] && v >= all[1] && v <= all[3]);
  }
  assert.deepEqual(framedBox(CAMERA, pose, { ...tp, size: undefined }, 24, DIMS), job);
  assert.equal(framedBox(level, levelPose, { bounds: [-10, -120, 0, 10, -100, 20] }, 0, DIMS), null);
});

test('isTall: by the job\'s shape on the picture', () => {
  const pose = cameraPose(CAMERA), tall = (x0, y0, x1, y1, h) => isTall(CAMERA, pose, { bounds: [x0, y0, 0, x1, y1, h], size: [x1 - x0, y1 - y0, h] }, DIMS);
  assert.equal(isTall(CAMERA, pose, mockToolpath(), DIMS), false);
  assert.equal(isTall(CAMERA, pose, mockToolpath('tall'), DIMS), true);
  assert.equal(tall(92.31, 109.86, 247.69, 210.14, 88), false, 'a desk stand, 156 x 101 x 88');
  assert.equal(tall(20, 30, 320, 295, 38), false, 'a glider, 300 x 265 x 38');
  assert.equal(tall(125, 130, 215, 190, 200), true, 'a 90 x 60 x 200 tower');
});

test('pictureView: a job and its lines fill the clear area less its margin, centred, the picture still covering it', () => {
  const cfg = { margin: [100, 44], maxZoom: 5, dims: DIMS };
  const small = { bounds: [-40, 100, 0, 40, 140, 40] }, drop = 50; // 80 × 40 × 40 mm, its top 10 mm under the eye
  const box = framedBox(level, levelPose, small, drop, DIMS), v = pictureView(level, levelPose, small, drop, cfg, WHOLE_BOX);
  near(v.zoom, Math.min(1480 / (box[2] - box[0]), 992 / (box[3] - box[1])), 1e-9);
  assert.ok(v.zoom > 1 && v.zoom < 5);
  const [u0, v0, u1, v1] = shownBox(box, v);
  near((u0 + u1) / 2, 840, 1e-9); near((v0 + v1) / 2, 540, 1e-9);
  assert.equal(pictureView(level, levelPose, { bounds: [-1, 100, 0, 1, 102, 2] }, 12, cfg, WHOLE_BOX).zoom, 5); // capped: past it the camera's pixels only blur
  // off to the side: the picture's edge stays at the area's edge rather than showing black beyond it
  const sv = pictureView(level, levelPose, { bounds: [-300, 100, 0, -250, 120, 20] }, drop, { ...cfg, maxZoom: 3 }, WHOLE_BOX);
  assert.ok(sv.zoom > 1); assert.equal(sv.x, 0);
  const low = pictureView(level, levelPose, small, 140, { ...cfg, maxZoom: 3 }, WHOLE_BOX); // the plate far down: the foot of the picture at the area's foot
  near(low.y, 1080 * (1 - low.zoom), 1e-9);
});

test('pictureView: the walls to come above the picture bring it down as far as their top needs; too tall for the area, their top goes, not the foot', () => {
  const cfg = { margin: [100, 44], maxZoom: 3, dims: DIMS };
  const tower = { bounds: [-5, 100, 0, 5, 110, 250] }, drop = 5; // the top 245 mm up, 100 mm off: above the picture
  const box = framedBox(level, levelPose, tower, drop, DIMS), v = pictureView(level, levelPose, tower, drop, cfg, WHOLE_BOX), shown = shownBox(box, v);
  assert.ok(box[1] < 0 && v.y > 0 && v.zoom > 1);
  near(shown[1], 44, 1e-9); near(shown[3], 1036, 1e-9);
  const short = [0, 0, 1680, 400], cut = pictureView(level, levelPose, tower, drop, cfg, short), c = shownBox(box, cut);
  assert.equal(cut.zoom, 1); near(c[3], 400 - 44, 1e-9); assert.ok(c[1] < 0);
});

test('pictureView: through a whole print, wide or tall, the job, its lines and their figures stay in the clear area', () => {
  const pose = cameraPose(CAMERA), px = 1680 / 1116, caption = 118;
  for (const [tp, areas] of [[mockToolpath(), [[0, 0, 1116, 795], [0, 0, 1116, 795 - caption]]], [mockToolpath('tall'), [[276, 0, 1116, 997], [276, 0, 1116, 997 - caption]]]]) {
    for (const a of areas.map((r) => r.map((v) => v * px))) for (const drop of tp.layers) {
      const v = pictureView(CAMERA, pose, tp, drop, OVERLAY, a), s = shownBox(framedBox(CAMERA, pose, tp, drop, OVERLAY.dims), v);
      assert.ok(s[0] >= a[0] && s[1] >= a[1] && s[2] <= a[2] && s[3] <= a[3], `out of the area at ${drop} mm: ${s} / ${a}`);
      for (const { mid } of dimensions(CAMERA, pose, tp, drop, OVERLAY.dims)) {
        const u = v.zoom * mid[0] + v.x, w = v.zoom * mid[1] + v.y;
        assert.ok(u - 85 >= a[0] && u + 85 <= a[2] && w + OVERLAY.dims.pill / 2 <= a[3], `a figure under a gauge at ${drop} mm`);
      }
    }
  }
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
