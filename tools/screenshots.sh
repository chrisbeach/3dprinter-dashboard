#!/usr/bin/env bash
# Retakes every picture in the README (docs/screenshots/) from the mock feed, with a real clip of the printer's
# chamber camera in the camera's place and that job's toolpath drawn over it (docs/example/: an H2S printing layer 48
# of 261). Run it after any change to the page's layout or look, and commit the pictures with the change.
#
#   tools/screenshots.sh            # needs google-chrome, websocket-client and Pillow (as tools/shot.py), and ffmpeg
set -euo pipefail
cd "$(dirname "$0")/.."
PORT=${SCREENSHOT_PORT:-8395}
CDP=${SCREENSHOT_CDP_PORT:-9395}
OUT=docs/screenshots
TMP=$(mktemp -d ./.screenshots-tmp.XXXX) # inside the served tree: the live view's frames are served from it
python3 -m http.server -b 127.0.0.1 "$PORT" >/dev/null 2>&1 &
SERVER=$!
trap 'kill $SERVER 2>/dev/null || true; rm -rf "$TMP"' EXIT
sleep 1
kill -0 "$SERVER" 2>/dev/null || { echo "port $PORT is busy: set SCREENSHOT_PORT" >&2; exit 1; }

PAGE="http://127.0.0.1:$PORT/web/printer.html?mock=1"
CAMERA="printerstill=/docs/example/chamber.webm&printertoolpath=/docs/example/toolpath.json&printerlayer=48"
# live.webp: the clip's frames shown one at a time as the camera picture, each captured once it is drawn, so the
# animation runs at the clip's 15 fps whatever speed the capture runs at. (Seeking a paused <video> does not work:
# headless Chrome reports the seek done before it draws the frame.)
mkdir "$TMP/clip"
ffmpeg -loglevel error -i docs/example/chamber.webm -q:v 3 "$TMP/clip/c%04d.jpg"
FRAMES=$(ls "$TMP/clip" | wc -l)
CLIP="/${TMP#./}/clip"
STEP="const im = document.querySelector('#printer img.still'); im.src = '$CLIP/c' + String(i + 1).padStart(4, '0') + '.jpg';
  await im.decode(); await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));"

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
shot "printer=runout&$CAMERA" "$OUT/runout.png"
shot "config=absent.json&printer=printing&printerstill=/docs/example/chamber.webm" "$OUT/no-extensions.png"
shot "printer=printing&printerstill=$CLIP/c0001.jpg&printertoolpath=/docs/example/toolpath.json&printerlayer=48" "$TMP/l.png" --wait 5 --frames "$FRAMES" --interval 0 --frame-eval "$STEP"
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
frames[0].save(webp, save_all=True, append_images=frames[1:], duration=67, loop=0, quality=70, method=4)
EOF
ls -la "$OUT"
