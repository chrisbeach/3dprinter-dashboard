// Sparklines: samples → points in an SVG viewBox. Each renderer names its own box (its viewBox width and the y its
// lowest and highest values sit at) and draws the points its way — a line, a filled area. Pure (no DOM).

/** The box's scales for a range {t0, t1, lo, hi}: x(t) over [t0, t1] → 0..box.w; y(v) over [lo, hi] → box.y0 (at lo) to
 *  box.y1 (at hi) — SVG's y runs down, so y0 > y1 — unclamped, for a mark outside the range (a zero line). A flat range
 *  (hi = lo) lies along y0. */
export function sparkScale({ t0, t1, lo, hi }, box) {
  const span = hi - lo || 1;
  return { x: (t) => ((t - t0) / (t1 - t0)) * box.w, y: (v) => box.y0 - ((v - lo) / span) * (box.y0 - box.y1) };
}

/** Samples [[t, v]] → [[x, y]] in the box, each value clamped to [lo, hi]. */
export function sparkPoints(pts, range, box) {
  const { x, y } = sparkScale(range, box);
  return pts.map(([t, v]) => [x(t), y(Math.min(range.hi, Math.max(range.lo, v)))]);
}

/** Points → an SVG `points` attribute, to 0.1 of a unit. */
export const pointsAttr = (xy) => xy.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ');

/** A filled area's polygon under (or over) a line: down to `base` at both ends. */
export const areaAttr = (xy, base) => `${xy[0][0].toFixed(1)},${base} ${pointsAttr(xy)} ${xy.at(-1)[0].toFixed(1)},${base}`;
