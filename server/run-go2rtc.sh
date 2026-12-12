#!/bin/sh
# Run go2rtc for the chamber camera. The camera stream (it carries the access code) is written at each start from
# PRINTER_HOST and the access code, read as the server reads them (environment, then .env); go2rtc.yaml comes second.
set -eu
cd "$(dirname "$0")"
STREAMS="$("${PYTHON:-python3}" printer_config.py go2rtc-streams)"
exec bin/go2rtc -config "$STREAMS" -config go2rtc.yaml
