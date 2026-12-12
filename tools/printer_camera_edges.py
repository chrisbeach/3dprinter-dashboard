#!/usr/bin/env python3
"""Find a job's outlines in a camera frame near where a camera fit puts them, for tools/printer_camera_fit.py's
"outlines": for each picture column the projected outline crosses, the strongest edge of the given polarity within
±win px. Fit once with a few outlines marked by hand, then let this find the rest in every frame and refit.

    python3 tools/printer_camera_edges.py frame.jpg <layer> camera.json toolpath.json check.png SPECS [crop]

SPECS is JSON: [{"name", "z": mm up the plate or "top" (the layer being printed), "x": [lo, hi], "y": [lo, hi] (the
part of the outer wall), "sign": 1 dark above → light below | -1 light above → dark below, "win": px, "xr": [u0, u1]
(the columns to search), "lowest": false to follow the outline's highest point in a column}]; or a silhouette, {"name", "side": "left" | "right",
"z": [lo, hi], "x", "y", "sign": 1 dark → light going right | -1, "win", "vr": [v0, v1] (the rows to search)}. Prints {name: [[u, v]]};
check.png marks what it found (cyan / red) over where the fit puts the outline (yellow).
For example, for a part printed in two colours (the first 10.6 mm pale, then dark): {"z": 10.6, "sign": 1} its colour
change, {"z": 0, "sign": -1} its foot, {"z": "top", "sign": -1, "lowest": false} its top rim, {"side": "left",
"z": [12, 198], "sign": -1} its left side.
"""
import sys, json
sys.path.insert(0, __import__('os').path.dirname(__file__))
import numpy as np
from PIL import Image, ImageDraw
from scipy.ndimage import gaussian_filter
from printer_camera_fit import project, outline_points
frame, layer, cam = sys.argv[1], int(sys.argv[2]), json.load(open(sys.argv[3]))
tp = json.load(open(sys.argv[4]))
tp = tp.get('toolpath', tp)
out, specs = sys.argv[5], json.loads(sys.argv[6])  # [{"name", "z", "x", "y", "sign": +1 dark->light going down | -1, "win", "xr": [u0, u1]}]
drop = tp["layers"][layer - 1]
g = gaussian_filter(np.asarray(Image.open(frame).convert('L')).astype(float), 1.2)
im = Image.open(frame).convert('RGB'); d = ImageDraw.Draw(im)
res = {}
for s in specs:
    side = s.get("side")
    zs = np.arange(s["z"][0], min(s["z"][1], drop) + 1e-9, 1.0) if side else [s["z"] if s["z"] != "top" else drop]
    pts = np.concatenate([outline_points(tp, z, s["x"], s["y"]) for z in zs]) - [0, 0, drop]
    uv = project(cam, pts); uv = uv[~np.isnan(uv).any(1)]
    found = []
    if side:  # a silhouette: down the rows, the strongest edge across each near the projected wall's extent
        for v in range(int(s["vr"][0]), int(s["vr"][1]) + 1, 8):
            row = uv[np.abs(uv[:, 1] - v) < 3, 0]
            if not len(row): continue
            uc = row.min() if side == "left" else row.max()
            lo, hi = int(uc - s["win"]), int(uc + s["win"])
            if lo < 3 or hi > 1676: continue
            gx = s["sign"] * (g[v, lo + 2:hi + 2] - g[v, lo - 2:hi - 2])
            found.append([lo + int(np.argmax(gx)), v])
            d.point((uc, v), fill=(255, 255, 0))
    else:
        for u in range(int(s["xr"][0]), int(s["xr"][1]) + 1, 8):
            near = uv[np.abs(uv[:, 0] - u) < 3]
            if not len(near): continue
            vc = near[:, 1].max() if s.get("lowest", True) else near[:, 1].min()
            lo, hi = int(vc - s["win"]), int(vc + s["win"])
            if lo < 3 or hi > 1076: continue
            gy = s["sign"] * (g[lo + 2:hi + 2, u] - g[lo - 2:hi - 2, u])
            found.append([u, lo + int(np.argmax(gy))])
            d.point((u, vc), fill=(255, 255, 0))
    res[s["name"]] = found
    for u, v in found: d.ellipse([u - 2, v - 2, u + 2, v + 2], outline=(255, 0, 0) if s["sign"] < 0 else (0, 255, 255))
print(json.dumps(res))
im.crop(json.loads(sys.argv[7]) if len(sys.argv) > 7 else (0, 0, 1680, 1080)).save(out)
