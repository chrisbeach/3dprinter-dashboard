// The H2S's chamber camera as a lens: where a point on the plate shows in the camera's 1680x1080 picture, so the walls
// of the job — read from the sliced g-code by the plan service — can be drawn over the live picture where the printer
// will put them.
// Pure (no DOM, no Three.js); tested by `node tools/test_printer_camera.mjs`. printer-overlay.js's vertex shader does
// the same sums as `project` on the GPU.
//
// The world is the printer's own: x and y the g-code's plate millimetres, z millimetres up from the plate. The camera is
// fixed to the frame and the toolhead only moves in x and y, but the PLATE moves: it starts each job up at the nozzle
// and drops one layer at a time. So a point at height z on the plate, while the nozzle prints at `drop` mm, is at
// z − drop in the camera's fixed world: the plate is at −drop, the layer being printed at 0.
//
// The lens is OpenCV's fisheye model (Kannala-Brandt): r = |(x, y)| / z of the point in the camera's frame, θ = atan r,
// θd = θ (1 + k1θ² + k2θ⁴ + k3θ⁶ + k4θ⁸), pixel = f · (x, y) θd / (r z) + c. printer.js CAMERA holds the fit
// (tools/printer_camera_fit.py, from frames of a real print with its plate at known heights).

/** Rodrigues: a rotation vector [rx, ry, rz] (axis × angle, radians) → its 3x3 matrix, rows first. */
export function rotation([rx, ry, rz]) {
  const a = Math.hypot(rx, ry, rz);
  if (a < 1e-12) return [1, 0, 0, 0, 1, 0, 0, 0, 1];
  const [x, y, z] = [rx / a, ry / a, rz / a], c = Math.cos(a), s = Math.sin(a), C = 1 - c;
  return [
    c + x * x * C, x * y * C - z * s, x * z * C + y * s,
    y * x * C + z * s, c + y * y * C, y * z * C - x * s,
    z * x * C - y * s, z * y * C + x * s, c + z * z * C,
  ];
}

/** The camera's frame from CAMERA: {R (rows first), t, eye (its centre in the world)}. */
export function cameraPose(cam) {
  const R = rotation(cam.r), t = cam.t;
  const eye = [0, 1, 2].map((j) => -(R[j] * t[0] + R[3 + j] * t[1] + R[6 + j] * t[2])); // −Rᵀt
  return { R, t, eye };
}

/** A world point [x, y, z] (mm, z already less the plate's drop) → [u, v] picture pixels, or null behind the camera. */
export function project(cam, pose, [x, y, z]) {
  const { R, t } = pose;
  const X = R[0] * x + R[1] * y + R[2] * z + t[0];
  const Y = R[3] * x + R[4] * y + R[5] * z + t[1];
  const Z = R[6] * x + R[7] * y + R[8] * z + t[2];
  if (Z <= 0) return null;
  const r = Math.hypot(X, Y) / Z;
  const th = Math.atan(r), t2 = th * th, [k1, k2, k3, k4] = cam.k;
  const thd = th * (1 + t2 * (k1 + t2 * (k2 + t2 * (k3 + t2 * k4))));
  const s = r > 1e-12 ? thd / (r * Z) : 1 / Z;
  return [cam.f[0] * X * s + cam.c[0], cam.f[1] * Y * s + cam.c[1]];
}

/** How far the plate has dropped (mm) while the printer prints `layer` (from 1) of the job's walls (toolpath.layers:
 *  each layer's top), or null when there is no telling: no layer yet, or past the job's last. On the last layer the
 *  end g-code then lowers the plate, turning the heaters off as it goes (toolpath.finish: [{heater, z}], in its order):
 *  with the heaters `off` (['bed', 'nozzle'], those whose target reads 0) the plate is at the z of the latest of those
 *  steps. The printer reports neither the plate's height nor its place in the g-code, so the heaters are the clue. */
export function plateDrop(toolpath, layer, off = []) {
  const tops = toolpath?.layers;
  if (!tops?.length || !(layer >= 1) || layer > tops.length) return null;
  if (layer === tops.length) {
    const step = (toolpath.finish ?? []).findLast((f) => off.includes(f.heater));
    if (step) return step.z;
  }
  return tops[layer - 1];
}

/** Where the job stands in the picture at this drop: [u0, v0, u1, v1] (picture px) around its bounds' corners and edge
 *  midpoints, top and foot (the fisheye bows straight edges, so the midpoints count too), or null if none of it shows. */
export function jobBox(cam, pose, toolpath, drop) {
  const [x0, y0, z0, x1, y1, z1] = toolpath.bounds, xm = (x0 + x1) / 2, ym = (y0 + y1) / 2;
  let u0 = Infinity, v0 = Infinity, u1 = -Infinity, v1 = -Infinity;
  for (const z of [z0 - drop, z1 - drop]) {
    for (const [x, y] of [[x0, y0], [x1, y0], [x0, y1], [x1, y1], [xm, y0], [xm, y1], [x0, ym], [x1, ym]]) {
      const p = project(cam, pose, [x, y, z]);
      if (!p) continue;
      u0 = Math.min(u0, p[0]); u1 = Math.max(u1, p[0]); v0 = Math.min(v0, p[1]); v1 = Math.max(v1, p[1]);
    }
  }
  return Number.isFinite(u0) ? [u0, v0, u1, v1] : null;
}

/** How to show the picture so the job fills it: {zoom, x, y} — the picture scaled by `zoom` (≥ 1) about its top left,
 *  then moved by x, y (picture px), so a picture point p shows at zoom·p + (x, y). A small job is zoomed until it
 *  spans `fill` of the box's width or height, at most `maxZoom` (the camera's own pixels are all there is: past that
 *  the picture only blurs), and centred on, as far as the picture still covers the box's sides and foot. Its top is
 *  kept `margin` px clear of the box's top: early in a print the plate is up by the nozzle, near the top of the
 *  picture, and the walls still to come reach above it, so the picture moves down, at most `maxShift` of its height. A job too big to zoom is shown whole, moved down only (x 0, zoom 1). */
export function pictureView(cam, pose, toolpath, drop, { margin, maxShift, fill, maxZoom }) {
  const [W, H] = cam.size, box = jobBox(cam, pose, toolpath, drop);
  if (!box) return { zoom: 1, x: 0, y: 0 };
  const [u0, v0, u1, v1] = box;
  const zoom = Math.max(1, Math.min(maxZoom, (fill * W) / Math.max(u1 - u0, 1), (fill * H) / Math.max(v1 - v0, 1)));
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const x = clamp(W / 2 - (zoom * (u0 + u1)) / 2, W * (1 - zoom), 0);
  const top = Math.min(maxShift * H, Math.max(0, margin - zoom * v0)); // as far down as the job's top needs
  const y = zoom * (v1 - v0) + 2 * margin > H ? top : clamp(H / 2 - (zoom * (v0 + v1)) / 2, H * (1 - zoom), top);
  return { zoom, x, y };
}

/** The job's size as dimension lines on the picture, as a drawing would show it: its width along the plate's x and its
 *  depth along y, each `gap` mm out from the side of the job nearest the camera, at the plate; its height rising from
 *  the far end of the width's line. Each line is `steps` straight pieces, so it bends with the lens as the walls do.
 *  → [{axis: 'x' | 'y' | 'z', mm: the size (toolpath.size), line: [[u, v]...] (picture px), ticks: [[[u, v], [u, v]]]
 *  (a stroke `tick` mm long across each end), mid: [u, v] (where its figure goes)}], a line any point of which is behind
 *  the camera left out; [] when the toolpath does not say the job's size. */
export function dimensions(cam, pose, toolpath, drop, { gap, tick, steps = 16 }) {
  const size = toolpath.size;
  if (!size) return [];
  const [x0, y0, z0, x1, y1, z1] = toolpath.bounds, zb = z0 - drop, zt = z1 - drop;
  const far = (a, lo, hi) => (a === lo ? hi : lo);
  const dist = ([x, y]) => Math.hypot(x - pose.eye[0], y - pose.eye[1], zb - pose.eye[2]);
  const [xc, yc] = [[x0, y0], [x1, y0], [x0, y1], [x1, y1]].reduce((a, b) => (dist(b) < dist(a) ? b : a));
  const sx = xc === x0 ? -1 : 1, sy = yc === y0 ? -1 : 1; // outwards, away from the job
  const xo = far(xc, x0, x1), yw = yc + sy * gap, xd = xc + sx * gap, xh = xo - sx * gap;
  const line = (axis, mm, a, b, across) => {
    const pts = [];
    for (let k = 0; k <= steps; k++) {
      const p = project(cam, pose, a.map((v, i) => v + ((b[i] - v) * k) / steps));
      if (!p) return null;
      pts.push(p);
    }
    const ticks = [a, b].map((e) => [project(cam, pose, e.map((v, i) => v - across[i] * tick / 2)), project(cam, pose, e.map((v, i) => v + across[i] * tick / 2))]);
    if (ticks.flat().some((p) => !p)) return null;
    return { axis, mm, line: pts, ticks, mid: pts[steps >> 1] };
  };
  return [
    line('x', size[0], [x0, yw, zb], [x1, yw, zb], [0, 1, 0]),
    line('y', size[1], [xd, y0, zb], [xd, y1, zb], [1, 0, 0]),
    line('z', size[2], [xh, yw, zb], [xh, yw, zt], [1, 0, 0]),
  ].filter(Boolean);
}

/** The job's walls (the plan service's toolpath: bands of outer-wall loops in 1/quantum mm) → a mesh of upright quads, each band
 *  a strip from its z0 to its z1 along each loop: {position (x, y, z), normal (nx, ny: the wall's facing, level),
 *  index, count}. Edges longer than `maxEdge` mm are split, so a straight wall bends with the lens as the camera sees it. */
export function wallMesh(toolpath, maxEdge = 4) {
  const q = toolpath.quantum, pos = [], nrm = [], idx = [];
  for (const band of toolpath.bands) {
    for (const flat of band.loops) {
      const pts = [];
      for (let i = 0; i + 1 < flat.length; i += 2) {
        const p = [flat[i] / q, flat[i + 1] / q], last = pts.at(-1);
        if (last) {
          const len = Math.hypot(p[0] - last[0], p[1] - last[1]);
          if (len < 1e-6) continue;
          const n = Math.ceil(len / maxEdge);
          for (let k = 1; k < n; k++) pts.push([last[0] + ((p[0] - last[0]) * k) / n, last[1] + ((p[1] - last[1]) * k) / n]);
        }
        pts.push(p);
      }
      if (pts.length < 2) continue;
      const closed = Math.hypot(pts[0][0] - pts.at(-1)[0], pts[0][1] - pts.at(-1)[1]) < 1e-3;
      const base = pos.length / 3;
      for (let i = 0; i < pts.length; i++) {
        // the facing at a point: square to the loop, averaged over the edges either side
        const a = pts[i > 0 ? i - 1 : closed ? pts.length - 2 : 0], b = pts[i < pts.length - 1 ? i + 1 : closed ? 1 : i];
        const dx = b[0] - a[0], dy = b[1] - a[1], len = Math.hypot(dx, dy) || 1;
        for (const z of [band.z0, band.z1]) { pos.push(pts[i][0], pts[i][1], z); nrm.push(dy / len, -dx / len); }
        if (i > 0) { const j = base + 2 * i; idx.push(j - 2, j - 1, j, j - 1, j + 1, j); }
      }
    }
  }
  return { position: new Float32Array(pos), normal: new Float32Array(nrm), index: new Uint32Array(idx), count: pos.length / 3 };
}
