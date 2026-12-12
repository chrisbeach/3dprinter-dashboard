#!/usr/bin/env python3
"""Fit the H2S chamber camera's lens and pose (web/printer.js CAMERA) to points seen in frames of a real print.

The Printer screen draws the job's walls over the live picture (web/printer-overlay.js), through the lens model of
web/printer-camera.js: OpenCV's fisheye model (Kannala-Brandt), the world the printer's own — the g-code's x, y in
plate millimetres, z up from the nozzle's plane, so the plate is at −drop while the nozzle prints at `drop` mm.

Observations are a JSON file:

    {"frames": [{"image": "f_123719_L23.jpg", "drop": 4.6,
                 "points": [{"name": "A front-left top", "xyz": [65.4, 137.8, 4.6], "px": [508, 297]}, ...]}]}

where `xyz` is the point on the PLATE (z up from the plate) and `drop` the height the nozzle prints at in that frame
(the layer's top; the job's toolpath gives each layer's). A frame may give `"layer"` and `--toolpath` the plan service's
answer, instead of `drop`. A frame may also give `"edges"`: pixels along a straight edge whose line is known but for
one offset that the fit finds too — `{"along": "y", "at": "plateLeft", "z": 0, "px": [[u, v], ...]}` is the line x =
plateLeft (a name shared by every frame that sees it), y free, z up from the plate: the plate's own edges, whose place
the g-code doesn't give. Each pixel's error is its distance to the line as drawn. And `"outlines"`: pixels along an
edge of the job itself — `{"z": 0.4, "x": [60, 185], "y": [130, 141], "px": [...]}` is the outer wall of the layer
at z (mm up the plate; `--toolpath` gives its loops) where it lies within the x and y ranges: an object's front edge
on the plate, or its top rim at the layer being printed.

    python3 tools/printer_camera_fit.py obs.json [--toolpath walls.json] [--draw outdir]

(`"eyes": [[x, y, z]...]` in obs.json: where to start the search for the camera, mm; the default tries all round the
plate, which is slow. The H2S's is near [-40, -60, 25]. tools/printer_camera_edges.py finds outlines in more frames.)

prints CAMERA as a JS literal and every point's error in picture pixels; `--draw` writes each frame with its points
(green: as marked, red: as fitted) and the job's walls (`--toolpath`) projected over it.
"""
import argparse
import json
import math
import os
import sys

import numpy as np
from scipy.optimize import least_squares

SIZE = (1680, 1080)


def rotation(r):
    """Rodrigues, as printer-camera.js `rotation`."""
    a = math.sqrt(r[0] ** 2 + r[1] ** 2 + r[2] ** 2)
    if a < 1e-12:
        return np.eye(3)
    x, y, z = r[0] / a, r[1] / a, r[2] / a
    c, s, C = math.cos(a), math.sin(a), 1 - math.cos(a)
    return np.array([[c + x * x * C, x * y * C - z * s, x * z * C + y * s],
                     [y * x * C + z * s, c + y * y * C, y * z * C - x * s],
                     [z * x * C - y * s, z * y * C + x * s, c + z * z * C]])


def project(cam, pts):
    """World points (N, 3) → picture pixels (N, 2), as printer-camera.js `project` (NaN behind the camera)."""
    R, t = rotation(cam["r"]), np.asarray(cam["t"])
    P = pts @ R.T + t
    r = np.hypot(P[:, 0], P[:, 1]) / P[:, 2]
    th = np.arctan(r)
    k1, k2, k3, k4 = cam["k"]
    t2 = th * th
    thd = th * (1 + t2 * (k1 + t2 * (k2 + t2 * (k3 + t2 * k4))))
    s = np.where(r > 1e-12, thd / np.maximum(r, 1e-12) / P[:, 2], 1 / P[:, 2])
    out = np.stack([cam["f"][0] * P[:, 0] * s + cam["c"][0], cam["f"][1] * P[:, 1] * s + cam["c"][1]], axis=1)
    out[P[:, 2] <= 0] = np.nan
    return out


def unpack(p, free_k):
    """The fit's parameters [r (3), t (3), f, fy/fx, k1, k2, cx − w/2, cy − h/2] → CAMERA."""
    k = [p[8], p[9] if free_k > 1 else 0.0, 0.0, 0.0]
    return {"size": list(SIZE), "f": [p[6], p[6] * p[7]], "c": [SIZE[0] / 2 + p[10], SIZE[1] / 2 + p[11]],
            "k": k, "r": list(p[0:3]), "t": list(p[3:6])}


LINE = np.arange(-80.0, 420.0, 1.5)  # mm along an edge, where it is drawn to find a pixel's nearest point


def edges(spec):
    """[(frame index, along, name, z − drop, pixels (N, 2))] and the names of the offsets, in order."""
    out, names = [], []
    for fi, frame in enumerate(spec["frames"]):
        for e in frame.get("edges", []):
            if e["at"] not in names:
                names.append(e["at"])
            out.append((fi, e["along"], e["at"], e["z"] - frame["drop"], np.array(e["px"], float)))
    return out, names


def outline_points(toolpath, z, xr, yr, every=0.5):
    """The job's outer wall at z (the band that holds it) within the x and y ranges, every `every` mm along it."""
    q = toolpath["quantum"]
    band = min(toolpath["bands"], key=lambda b: 0 if b["z0"] <= z <= b["z1"] else min(abs(z - b["z0"]), abs(z - b["z1"])))
    out = []
    for loop in band["loops"]:
        pts = [(loop[i] / q, loop[i + 1] / q) for i in range(0, len(loop), 2)]
        for (ax, ay), (bx, by) in zip(pts, pts[1:]):
            n = max(1, int(math.hypot(bx - ax, by - ay) / every))
            for k in range(n + 1):
                x, y = ax + (bx - ax) * k / n, ay + (by - ay) * k / n
                if xr[0] <= x <= xr[1] and yr[0] <= y <= yr[1]:
                    out.append((x, y, z))
    return np.array(out)


def outlines(spec, toolpath):
    """[(world points (M, 3) less the frame's drop, pixels (N, 2), side)] for every frame's outlines. An outline with a
    `side` ("left" | "right") is a silhouette: pixels down the part's left or right edge in the picture, `z` [lo, hi]
    the heights it spans, compared with the projected wall's extent along each pixel's row."""
    out = []
    for frame in spec["frames"]:
        for o in frame.get("outlines", []):
            xr, yr = o.get("x", (-1e9, 1e9)), o.get("y", (-1e9, 1e9))
            if o.get("side"):  # the wall every 2 mm up, each level apart
                zs = np.arange(o["z"][0], min(o["z"][1], frame["drop"]) + 1e-9, 2.0)
                pts = [outline_points(toolpath, z, xr, yr, every=1.5) - [0, 0, frame["drop"]] for z in zs]
            else:
                pts = outline_points(toolpath, o["z"], xr, yr) - [0, 0, frame["drop"]]
            out.append((pts, np.array(o["px"], float), o.get("side")))
    return out


def shape_residuals(cam, pts, px, side):
    """An outline's pixels against where the camera draws it: the nearest point of it, or for a silhouette (pts one
    array per level) how far across each pixel is from the line through every level's leftmost / rightmost projected
    point, at its row (2 per pixel, the second 0)."""
    if not side:
        return nearest_residuals(project(cam, pts), px)
    flat = project(cam, np.concatenate(pts))
    ext, at = [], 0
    for level in pts:
        uv = flat[at:at + len(level)]
        at += len(level)
        uv = uv[~np.isnan(uv).any(1)]
        if len(uv):
            ext.append(uv[uv[:, 0].argmin() if side == "left" else uv[:, 0].argmax()])
    if len(ext) < 2:
        return np.full(px.size, 200.0)
    ext = np.array(sorted(ext, key=lambda e: e[1]))
    res = np.zeros((len(px), 2))
    res[:, 0] = px[:, 0] - np.interp(px[:, 1], ext[:, 1], ext[:, 0])
    return res.ravel()


def nearest_residuals(uv, px):
    uv = uv[~np.isnan(uv).any(1)]
    if not len(uv):
        return np.full(px.size, 2000.0)
    d = px[:, None, :] - uv[None, :, :]
    return d[np.arange(len(px)), np.argmin((d ** 2).sum(2), 1)].ravel()


def edge_residuals(cam, lines, names, offsets):
    res = []
    for _, along, name, z, px in lines:
        at = offsets[names.index(name)]
        pts = np.stack([np.full_like(LINE, at), LINE, np.full_like(LINE, z)], 1) if along == "y" else \
            np.stack([LINE, np.full_like(LINE, at), np.full_like(LINE, z)], 1)
        res.append(nearest_residuals(project(cam, pts), px))
    return np.concatenate(res) if res else np.zeros(0)


def observations(spec, toolpath):
    world, px, where = [], [], []
    for fi, frame in enumerate(spec["frames"]):
        drop = frame.get("drop")
        if drop is None:
            drop = toolpath["layers"][frame["layer"] - 1]
        frame["drop"] = drop
        for pt in frame.get("points", []):
            x, y, z = pt["xyz"]
            world.append([x, y, z - drop])
            px.append(pt["px"])
            where.append((fi, pt.get("name", "")))
    return np.array(world, float).reshape(-1, 3), np.array(px, float).reshape(-1, 2), where


# the priors: a px of error per this many px the lens's centre strays from the picture's (a fisheye's is near it), and
# per this much fy/fx strays from 1 (loose: 1.04 fitted for the H2S)
PRIOR = {"centre": 1.0, "aspect": float(os.environ.get("ASPECT_PRIOR", "1.0"))}


def residuals(p, world, px, free_k, lines=(), names=(), shapes=()):
    """Every observation's error in picture px, and the priors: a fisheye's centre near the picture's, square pixels."""
    cam = unpack(p, free_k)
    out = [np.array([p[10] / PRIOR["centre"], p[11] / PRIOR["centre"], (p[7] - 1) / PRIOR["aspect"]]), np.nan_to_num(project(cam, world) - px, nan=2000.0).ravel() if len(world) else np.zeros(0)]
    if lines:
        out.append(edge_residuals(cam, lines, names, p[12:]))
    out += [shape_residuals(cam, pts, px_, side) for pts, px_, side in shapes]
    return np.concatenate(out)


def look_at(eye, target, up=(0, 0, 1)):
    """A rotation vector and translation for a camera at `eye` looking at `target` (picture y down)."""
    eye, target = np.asarray(eye, float), np.asarray(target, float)
    zc = target - eye
    zc /= np.linalg.norm(zc)
    xc = np.cross(zc, up)
    xc /= np.linalg.norm(xc)
    yc = np.cross(zc, xc)
    R = np.stack([xc, yc, zc])
    # rotation matrix -> Rodrigues
    angle = math.acos(max(-1.0, min(1.0, (np.trace(R) - 1) / 2)))
    if angle < 1e-9:
        r = np.zeros(3)
    else:
        r = np.array([R[2, 1] - R[1, 2], R[0, 2] - R[2, 0], R[1, 0] - R[0, 1]]) * angle / (2 * math.sin(angle))
    return r, -R @ eye


def fit(world, px, free_k=2, starts=None, lines=(), names=(), guesses=None, shapes=()):
    """Least squares over many starting eyes around the plate; the best fit."""
    best = None
    extra = list(guesses or [0.0] * len(names))
    eyes = starts or [(ex, ey, ez) for ex in (-60, 0, 60, 170, 280, 340, 400) for ey in (-80, -40, 0, 40)
                      for ez in (-40, 0, 40, 100)]
    for eye in eyes:
        for target in ((170, 160, -30), (170, 160, 0), (120, 160, -60)):
            r, t = look_at(eye, target)
            for f in (500, 800, 1100):
                p0 = np.array([*r, *t, f, 1.0, 0.0, 0.0, 0.0, 0.0, *extra])
                try:
                    res = least_squares(residuals, p0, args=(world, px, free_k, lines, names, shapes), loss="soft_l1", f_scale=4.0,
                                        max_nfev=4000)
                except Exception:
                    continue
                if best is None or res.cost < best.cost:
                    best = res
    return best


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("observations")
    ap.add_argument("--toolpath")
    ap.add_argument("--draw")
    ap.add_argument("--camera", help="draw with this CAMERA (JSON) instead of fitting")
    args = ap.parse_args()
    spec = json.load(open(args.observations))
    toolpath = json.load(open(args.toolpath)) if args.toolpath else None
    if toolpath and "toolpath" in toolpath:
        toolpath = toolpath["toolpath"]
    world, px, where = observations(spec, toolpath)
    lines, names = edges(spec)
    shapes = outlines(spec, toolpath) if toolpath else []
    if args.camera:
        cam = json.load(open(args.camera))
    else:
        res = fit(world, px, lines=lines, names=names, guesses=[spec.get("offsets", {}).get(n, 0.0) for n in names],
                  shapes=shapes, starts=[tuple(e) for e in spec["eyes"]] if "eyes" in spec else None)
        cam = unpack(res.x, 2)
        for name, at in zip(names, res.x[12:]):
            print(f"  {name} = {at:.1f} mm", file=sys.stderr)
        if lines:
            e = edge_residuals(cam, lines, names, res.x[12:]).reshape(-1, 2)
            print(f"  edges: RMS {math.sqrt(float(np.mean((e ** 2).sum(1)))):.2f} px over {len(e)} pixels", file=sys.stderr)
        if len(world):
            err = np.hypot(*(project(cam, world) - px).T)
            for (fi, name), e in zip(where, err):
                print(f"  frame {fi} {name:28s} {e:6.1f} px", file=sys.stderr)
            print(f"points: RMS {math.sqrt(float(np.mean(err ** 2))):.2f} px, worst {float(err.max()):.1f}", file=sys.stderr)
        for i, (pts, px_, side) in enumerate(shapes):
            e = shape_residuals(cam, pts, px_, side).reshape(-1, 2)
            print(f"  outline {i}: RMS {math.sqrt(float(np.mean((e ** 2).sum(1)))):.2f} px over {len(e)}", file=sys.stderr)
        print(json.dumps({k: ([round(v, 6) for v in cam[k]]) for k in cam}))
    if args.draw:
        draw(spec, toolpath, cam, args.draw, os.path.dirname(os.path.abspath(args.observations)))


def draw(spec, toolpath, cam, outdir, base):
    from PIL import Image, ImageDraw
    os.makedirs(outdir, exist_ok=True)
    for fi, frame in enumerate(spec["frames"]):
        im = Image.open(os.path.join(base, frame["image"])).convert("RGB")
        d = ImageDraw.Draw(im)
        drop = frame["drop"]
        if toolpath:
            q = toolpath["quantum"]
            for band in toolpath["bands"][::3]:
                for loop in band["loops"]:
                    pts = np.array([[loop[i] / q, loop[i + 1] / q, band["z1"] - drop] for i in range(0, len(loop), 2)])
                    dense = [pts[0]]
                    for a, b in zip(pts, pts[1:]):
                        n = max(1, int(np.linalg.norm(b - a) / 3))
                        dense += [a + (b - a) * k / n for k in range(1, n + 1)]
                    uv = project(cam, np.array(dense))
                    d.line([tuple(p) for p in uv if not np.isnan(p).any()], fill=(80, 200, 255), width=1)
        for x0, y0, x1, y1 in ((0, 0, 340, 0), (340, 0, 340, 320), (340, 320, 0, 320), (0, 320, 0, 0)):  # the build area
            line = np.array([[x0 + (x1 - x0) * k / 60, y0 + (y1 - y0) * k / 60, -drop] for k in range(61)])
            uv = project(cam, line)
            d.line([tuple(p) for p in uv if not np.isnan(p).any()], fill=(255, 200, 0), width=2)
        for pt in frame.get("points", []):
            x, y, z = pt["xyz"]
            u, v = project(cam, np.array([[x, y, z - drop]]))[0]
            d.ellipse([pt["px"][0] - 5, pt["px"][1] - 5, pt["px"][0] + 5, pt["px"][1] + 5], outline=(0, 255, 0), width=2)
            if not math.isnan(u):
                d.line([pt["px"][0], pt["px"][1], u, v], fill=(255, 0, 0), width=2)
                d.ellipse([u - 3, v - 3, u + 3, v + 3], fill=(255, 0, 0))
        im.save(os.path.join(outdir, os.path.basename(frame["image"]).rsplit(".", 1)[0] + "-fit.jpg"), quality=88)


if __name__ == "__main__":
    main()
