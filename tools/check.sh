#!/usr/bin/env bash
# Every check before a commit: JS syntax, CSS brace balance, the page booting in headless Chrome in each mock state
# (no console errors), the type floor (no text under 17.4 px), the node and Python unit suites.
# Needs a static server on web/ at $DASHBOARD_PORT (default 8094): python3 -m http.server -d web $DASHBOARD_PORT
set -euo pipefail
cd "$(dirname "$0")/../web"
for f in *.js; do node --check "$f"; done
for f in *.css; do python3 -c "import sys; s=open(sys.argv[1]).read(); assert s.count('{')==s.count('}'), 'css brace imbalance: '+sys.argv[1]" "$f"; done
PORT="${DASHBOARD_PORT:-8094}"; SHOT_PORT="${DASHBOARD_SHOT_PORT:-9399}"; BASE="http://127.0.0.1:${PORT}"
# Every mock state, then the mock under two configs: none at all (config.json absent: no plan, overlay or power), and
# one with a plan and a power figure, inline as a data: URL (both answered by the mock).
FULL_CONFIG=$(python3 -c 'import json, urllib.parse; print(urllib.parse.quote("data:application/json," + json.dumps({"name": "TEST PRINTER", "plan": "http://plans.invalid/plan", "toolpath": None, "power": {"prometheus": "http://prom.invalid", "query": "printer_power_watts", "ageQuery": None, "label": "PRINTER PLUG", "unit": "WATTS"}}), safe=""))')
PAGES=("printer.html?mock=1" "printer.html?mock=1&printer=offline" "printer.html?mock=1&printer=fault" "printer.html?mock=1&printer=failed" "printer.html?mock=1&printer=notice" "printer.html?mock=1&printer=alert" "printer.html?mock=1&printer=runout" "printer.html?mock=1&printer=tall"
  "printer.html?mock=1&config=absent.json" "printer.html?mock=1&printer=paused&config=${FULL_CONFIG}")
for page in "${PAGES[@]}"; do
  out=$(python3 ../tools/shot.py "${BASE}/${page}" "/tmp/3dprinter-dashboard-check-${PORT}.png" --wait 4 --port "$SHOT_PORT") || true
  if ! grep -q '"ready":true' <<<"$out"; then echo "BOOT FAILED — /${page} did not reach ready"; echo "$out"; exit 1; fi
  if ! grep -q '"errors": *\[\]' <<<"$out"; then echo "CONSOLE ERRORS — /${page}"; echo "$out"; exit 1; fi
  echo "boot OK: /${page}"
done
urls=(); for p in "${PAGES[@]}"; do urls+=("${BASE}/${p}"); done
python3 ../tools/textaudit.py "${urls[@]}" --under 17.4 --fail --port "$SHOT_PORT" > "/tmp/3dprinter-dashboard-textaudit-${PORT}.log" || { echo "SMALL TEXT — see /tmp/3dprinter-dashboard-textaudit-${PORT}.log"; tail -20 "/tmp/3dprinter-dashboard-textaudit-${PORT}.log"; exit 1; }
echo "type floor OK"
for t in ../tools/test_*.mjs; do node "$t" > /dev/null || { echo "FAILED: $t"; exit 1; }; echo "unit OK: $(basename "$t")"; done
(cd ../server && py=python3 && { [ ! -x .venv/bin/python ] || py=.venv/bin/python; } && "$py" -B -m unittest -q test_*.py)
(cd ../studio && python3 -B -m unittest -q test_*.py)
echo "ALL CHECKS PASSED"
