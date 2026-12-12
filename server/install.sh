#!/bin/sh
# Set up 3dprinter-dashboard on this machine: the Python venv (server/.venv) and go2rtc (server/bin/go2rtc). No root needed.
# Then copy .env.example to .env, fill it in, and run the two services (deploy/ has systemd and supervisord examples).
set -eu
cd "$(dirname "$0")"
"${PYTHON:-python3}" -m venv .venv
.venv/bin/python -m pip install -q -r requirements.txt
sh bin/fetch-go2rtc.sh
.venv/bin/python -B -m unittest -q test_*.py
[ -f ../.env ] || echo "next: cp .env.example .env, then set PRINTER_HOST and the access code"
echo "run: server/.venv/bin/python server/printer_server.py   and   server/run-go2rtc.sh"
