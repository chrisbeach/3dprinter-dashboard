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
 *  each layer's top), or null when there is no telling: no layer yet, or past the job's last. */
export function plateDrop(toolpath, layer) {
  const tops = toolpath?.layers;
  if (!tops?.length || !(layer >= 1) || layer > tops.length) return null;
  return tops[layer - 1];
}

/** How far down to move the picture (picture pixels) so the whole of the finished job shows above the plate: early in a
 *  print the plate is up at the nozzle, near the top of the picture, and the walls still to come reach above it. The
 *  top of the job's bounds (corners and edge midpoints) at this drop, kept `margin` px clear of the picture's top,
 *  at most `maxShift` of its height (printer.js OVERLAY). */
export function pictureShift(cam, pose, toolpath, drop, { margin, maxShift }) {
  const [x0, y0, , x1, y1, z1] = toolpath.bounds;
  const z = z1 - drop, xm = (x0 + x1) / 2, ym = (y0 + y1) / 2;
  let top = Infinity;
  for (const [x, y] of [[x0, y0], [x1, y0], [x0, y1], [x1, y1], [xm, y0], [xm, y1], [x0, ym], [x1, ym]]) {
    const p = project(cam, pose, [x, y, z]);
    if (p) top = Math.min(top, p[1]);
  }
  if (!Number.isFinite(top)) return 0;
  return Math.max(0, Math.min(maxShift * cam.size[1], margin - top));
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
