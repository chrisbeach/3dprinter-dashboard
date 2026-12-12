#!/usr/bin/env bash
# Retakes every picture in the README (docs/screenshots/) from the mock feed, with a real clip of the printer's
# chamber camera in the camera's place and that job's toolpath drawn over it (docs/example/: an H2S printing layer 40
# of 261). Run it after any change to the page's layout or look, and commit the pictures with the change.
#
#   tools/screenshots.sh            # needs google-chrome, websocket-client and Pillow (as tools/shot.py)
set -euo pipefail
cd "$(dirname "$0")/.."
PORT=${SCREENSHOT_PORT:-8395}
CDP=${SCREENSHOT_CDP_PORT:-9395}
OUT=docs/screenshots
TMP=$(mktemp -d)
python3 -m http.server -b 127.0.0.1 "$PORT" >/dev/null 2>&1 &
SERVER=$!
trap 'kill $SERVER 2>/dev/null; rm -rf "$TMP"' EXIT
sleep 1

PAGE="http://127.0.0.1:$PORT/web/printer.html?mock=1"
CAMERA="printerstill=/docs/example/chamber.webm&printertoolpath=/docs/example/toolpath.json&printerlayer=40"
# live.webp: the clip stepped a tenth of a second a frame (paused and seeked, so the capture's own speed does not matter)
SEEK='const v = document.querySelector("#printer video.still"); v.pause(); v.currentTime = i / 10;
  await new Promise((r) => v.addEventListener("seeked", r, { once: true })); await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));'

shot() { # <query> <out> [shot.py options]: fails on any error the page logs
  local query=$1 out=$2; shift 2
  python3 tools/shot.py "$PAGE&$query" "$out" --port "$CDP" "$@" | python3 -c '
import json, sys
r = json.loads(next(l for l in sys.stdin.read().splitlines() if l.startswith("{")))
if not r.get("ready") or r.get("errors"): sys.exit("%s: ready=%s errors=%s" % (sys.argv[1], r.get("ready"), r.get("errors")))
' "$out"
}

shot "printer=printing&$CAMERA" "$OUT/printing.png"
shot "printer=fault&$CAMERA" "$OUT/fault.png"
shot "config=absent.json&printer=printing&printerstill=/docs/example/chamber.webm" "$OUT/no-extensions.png"
shot "printer=printing&$CAMERA" "$TMP/l.png" --wait 5 --frames 80 --interval 0 --frame-eval "$SEEK"
shot "$CAMERA" "$TMP/f.png" --wait 0.2 --frames 24 --interval 0.12

python3 - "$TMP" "$OUT/power-on.gif" <<'EOF'
import glob, os, re, sys
from PIL import Image
tmp, gif = sys.argv[1:]
order = lambda p: int(m.group(1)) if (m := re.search(r'_(\d+)\.png$', p)) else 0
frames = [Image.open(f).convert('RGB').resize((800, 450), Image.LANCZOS) for f in sorted(glob.glob(f'{tmp}/f*.png'), key=order)]
frames[0].save(gif, save_all=True, append_images=frames[1:], duration=[140] * (len(frames) - 1) + [2500], loop=0, optimize=True)
EOF

python3 - "$TMP" "$OUT/live.webp" <<'EOF'
import glob, re, sys
from PIL import Image
tmp, webp = sys.argv[1:]
order = lambda p: int(m.group(1)) if (m := re.search(r'_(\d+)\.png$', p)) else 0
frames = [Image.open(f).convert('RGB').resize((1280, 662), Image.LANCZOS) for f in sorted(glob.glob(f'{tmp}/l*.png'), key=order)]
frames[0].save(webp, save_all=True, append_images=frames[1:], duration=100, loop=0, quality=70, method=4)
EOF
ls -la "$OUT"
