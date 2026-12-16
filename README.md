# 3dprinter-dashboard

A live wall dashboard for a Bambu Lab 3D printer, read over the printer's own LAN connection, with a "hologram" of the final print overlaid on live video from the chamber.

![The live view: the chamber camera with the job's walls drawn over it as the print head moves](docs/screenshots/live.webp)

## Features

- Live chamber camera, relayed through [go2rtc](https://github.com/AlexxIT/go2rtc) (WebRTC, with MSE as the fallback)
- The job: name, percent, layer, time remaining and finish time
- A progress bar that becomes a heat map of the job's layers (needs the Studio uploader)
- The job's slicer settings: preset, layer height, walls, infill, supports, filament weight (needs the Studio uploader)
- A g-code "hologram" of the job's walls over the camera picture (needs the Studio uploader)
- The camera zooms in on the job while it prints (up to 2.5×), framed with its dimension lines in the part of the picture that nothing covers. The gauges lie along the foot of the picture for a wide job and down its side for a tall one. The picture is resampled straight from the camera's full 1680×1080 frame to the screen's pixels with a Lanczos-3 filter (WebGL 2), sharper than the browser's own scaling
- The job's width, depth and height as dimension lines over the hologram (needs the Studio uploader)
- Whether each AMS spool the job uses will last: what it still needs, how little it has to spare, or when it runs out, marked on the progress bar (needs the Studio uploader)
- The printer's name and model, as it announces itself on the LAN
- Nozzle, bed and chamber heaters, the part fan and the power draw, each with two hours of history
- AMS spools, a line each, with colour, humidity and what's left
- Faults in Bambu's own words, worst first
- Time until the plate has cooled enough to take the part off
- Optional power figure from Prometheus
- Read-only: the only message it sends the printer is a request for a full status report
- A power-on animation, and a standby/wake API for wall screens that frame several pages

| Fault | Spool running out |
|---|---|
| ![A fault pause](docs/screenshots/fault.png) | ![Slot 2 will run out before the job ends](docs/screenshots/runout.png) |

## Requirements

- A Bambu Lab printer on your LAN, with its LAN access code (from the printer's screen) and a fixed IP address.
- **Tested on the H2S only.** Other Bambu models are untested. The MQTT fields and the camera calibration for the overlay (`CAMERA` in `web/printer.js`) are the H2S's.
- Linux for the service: Python 3 with `venv`, plus `curl` and `sha256sum` for the go2rtc download (amd64, arm64 or armv7). Developed on Python 3.13.
- A browser for the page. It is designed at 1920 × 1080 and scales to fit any window.

## Quick start

```sh
git clone <repository URL> 3dprinter-dashboard && cd 3dprinter-dashboard
server/install.sh                 # venv in server/.venv, go2rtc in server/bin, unit tests
cp .env.example .env              # then set PRINTER_HOST and PRINTER_ACCESS_CODE
server/.venv/bin/python server/printer_server.py &
server/run-go2rtc.sh &
```

Open `http://<this machine>:8109/`.

To run both services all the time, use one of these:

- systemd user units: [`deploy/systemd/`](deploy/systemd/). The install steps are in the comment at the top of `3dprinter-dashboard.service`.
- supervisord: [`deploy/supervisor/3dprinter-dashboard.conf`](deploy/supervisor/3dprinter-dashboard.conf).

For fault descriptions, run [`server/update_hms.py`](server/update_hms.py) once (see Troubleshooting).

For the hologram, the heat map and the slicer settings, run the Studio uploader on the computer that runs Bambu Studio (see [The Studio uploader](#the-studio-uploader)):

```sh
python3 studio/studio_upload.py --dashboard http://<dashboard host>:8109 --token <PRINTER_WRITE_TOKEN>
```

![How the parts connect](docs/architecture.svg)

## Configuration

Settings come from environment variables, then from `.env` at the repository root. A variable already set in the environment wins. [`.env.example`](.env.example) lists them all.

| Variable | Default | Meaning |
|---|---|---|
| `PRINTER_HOST` | required | The printer's LAN address |
| `PRINTER_ACCESS_CODE` | | The LAN access code. Leave it empty to use `PRINTER_CODE_FILE` instead |
| `PRINTER_CODE_FILE` | `~/.config/bambu/access-code` | File holding the access code, re-read on every reconnect |
| `PRINTER_SERIAL` | learnt | The printer's serial. When empty it is learnt from the first report |
| `PRINTER_LISTEN` | `0.0.0.0:8109` | Where the service listens (`--listen` overrides) |
| `PRINTER_WEB_DIR` | `web/` | Directory served at `/` |
| `PRINTER_DATA_DIR` | `~/.local/share/3dprinter-dashboard` | go2rtc's generated stream file, and the uploaded job files (`jobs/`) |
| `PRINTER_FAULT_TEXTS` | `server/hms_en.json` | Fault descriptions written by `update_hms.py` |
| `PRINTER_GO2RTC_WS` | `http://127.0.0.1:1985/api/ws?src=printer` | go2rtc's player socket, relayed at `/printer/video` |
| `PRINTER_WRITE_TOKEN` | | When set, `PUT /printer/alert` and `PUT /printer/job` need `Authorization: Bearer <token>` |
| `PRINTER_NAME` | announced | The printer's name on the page. When empty, the name it announces on the LAN (the one set in Bambu Studio or Handy) |
| `PRINTER_PLAN_URL` | built in | Another plan service (heat-map bar and slicer settings) instead of this one's |
| `PRINTER_TOOLPATH_URL` | built in | Another toolpath service (the camera hologram) instead of this one's |
| `PRINTER_POWER_PROMETHEUS` | | Prometheus base URL for the power figure. Needs `PRINTER_POWER_QUERY` too |
| `PRINTER_POWER_QUERY` | | PromQL whose first sample is the printer's power |
| `PRINTER_POWER_AGE_QUERY` | | PromQL for the reading's age in seconds |
| `PRINTER_POWER_LABEL` | `POWER` | The power gauge's label |
| `PRINTER_POWER_UNIT` | `WATTS` | The power gauge's unit |
| `PRINTER_ENV_FILE` | `.env` | Read this file instead of `.env` |

## The Studio uploader

The hologram, the heat map and the slicer settings come from the sliced file Bambu Studio sends the printer. The printer
does not report that file over MQTT, so [`studio/studio_upload.py`](studio/studio_upload.py) sends the dashboard a
copy. Run it on the computer that runs Bambu Studio. It needs Python 3.8 or later and nothing else.

When you press *Print plate*, Studio writes the sliced plate it sends, `Metadata/.<n>.<m>.3mf`, in the project's folder
under its temp directory (`bamboo_model/`). The uploader watches for those files and `PUT`s each new one to
`/printer/job`. The service keeps the newest 20. When the printer starts a job, the job claims the newest upload of the
last 6 hours that has the same number of layers, and keeps it through restarts and reprints. Until a job has a file,
the page leaves those features out.

```sh
python3 studio/studio_upload.py --dashboard http://<dashboard host>:8109 --token <PRINTER_WRITE_TOKEN>
```

The options can also be set as environment variables: `PRINTER_DASHBOARD_URL`, `PRINTER_WRITE_TOKEN` and `STUDIO_TMP`
(Studio's `bamboo_model` folder, if it is not found). To run it whenever you are logged in on Linux, use the systemd
user unit [`studio/studio-upload.service`](studio/studio-upload.service).

- **Tested with the Bambu Studio Flatpak on Linux.** The uploader also looks in `$TMPDIR` (macOS), `%TEMP%` (Windows)
  and `/tmp`, but those have not been tested.
- Jobs started from Bambu Handy, from another computer or from the printer's SD card have no upload, so they get no
  hologram, heat map or settings.
- The sent file cannot say whether the preset had unsaved changes, or which settings an object overrides. The built-in
  plan answers `edited: null` and `objects: {}`.

## Optional extensions

Each extension is off until configured. Without it, the page leaves that feature out. The plan and toolpath are built in (see [The Studio uploader](#the-studio-uploader)); `PRINTER_PLAN_URL` and `PRINTER_TOOLPATH_URL` replace them with your own services. The page fetches the plan, toolpath and Prometheus URLs **itself**, so the browser must be able to reach them, and they must allow CORS from the page's origin. `printing` is 1 while that job is on the printer. The answer's `job` must equal the `job` asked for, or the page ignores the answer.

**Plan service** (built in, or `PRINTER_PLAN_URL`): turns the progress bar into a heat map of the layers and lists the job's slicer settings. `starts[i]` is when layer i+1 starts, in minutes from the job's start, and the last entry is the job's end. `first` is the printer's countdown at the start. `slowness` runs from 0 (quick) to 1 (slow) for each layer. `filament` (optional) says how much of each of the job's filaments (`T0`, `T1`…, the printer's `mapping`) has been used by each of `starts`, in grams; the page weighs it against what the AMS says is left on the spool that feeds it. Either of `plan` and `settings` may be `null`.

```text
GET <PRINTER_PLAN_URL>?job=<the printer's job name>&printing=0|1
{"job": "bracket_v3.gcode.3mf",
 "plan": {"first": 164.5, "starts": [5, 11, 17, 23, 23.4, ...], "slowness": [1, 1, 1, 0, ...],
          "filament": [{"filament": 0, "grams": [0, 3.1, 6.2, 9.4, 9.6, ...]}]},
 "settings": {"preset": "0.16mm Standard", "edited": false, "objects": {"layer_height": ["0.12"]},
              "layer": 0.16, "walls": 3, "infill": 15, "pattern": "gyroid", "support": "tree(auto)", "weight": 94.4}}
```

**Toolpath service** (built in, or `PRINTER_TOOLPATH_URL`): the job's outer walls from its sliced g-code, drawn over the camera. Coordinates are the g-code's plate coordinates. Loops are flat `[x, y, x, y, …]` lists in 1/`quantum` mm. `layers` holds each layer's top z in mm. `size` (optional) is the part's width, depth and height in mm, as Studio measures it, for the dimension lines. `finish` (optional) says where the end g-code leaves the plate after the last layer: `[{"heater": "bed" | "nozzle", "z": mm}]`, in the order it turns those heaters off, each `z` where the plate rests from then on. The printer reports no plate height, so the page reads a heater's target going to 0 as the cue. The answer's `toolpath` may be `null`.

```text
GET <PRINTER_TOOLPATH_URL>?job=<the printer's job name>&printing=0|1
{"job": "bracket_v3.gcode.3mf",
 "toolpath": {"layers": [0.2, 0.4, ...], "bounds": [x0, y0, z0, x1, y1, z1], "quantum": 100,
              "bands": [{"z0": 0, "z1": 0.8, "loops": [[12500, 13000, 21500, 13000, ...]]}], "size": [90.4, 60.4, 57.2]}}
```

**Power from Prometheus** (`PRINTER_POWER_*`): the page runs `GET <prometheus>/api/v1/query?query=<PRINTER_POWER_QUERY>` every minute and shows the first sample, and `GET <prometheus>/api/v1/query_range` of the same query over the last 2 hours for its trend. The gauge shows a dash if the reading is more than 5 minutes old (by the age query, if one is set) or Prometheus hasn't answered for 5 minutes.

**Write token** (`PRINTER_WRITE_TOKEN`): protects `PUT /printer/alert` and `PUT /printer/job`. Without it, anyone who can reach the service can put up an alert or upload a job file.

```sh
curl -X PUT -H "Authorization: Bearer $PRINTER_WRITE_TOKEN" -d '{"text": "Wrong filament loaded", "minutes": 30}' http://<host>:8109/printer/alert
```

**Embedding API**: a parent page that frames the dashboard in an `<iframe>` can switch it off and back on. In standby the screen goes dark and the camera and the overlay stop.

```js
frame.contentWindow.postMessage({ dashboard: 'standby' }, '*');
frame.contentWindow.postMessage({ dashboard: 'wake' }, '*');   // replays the power-on sequence
```

## HTTP API

| Method and path | What it does |
|---|---|
| `GET /` | The page (`web/printer.html`) and its files |
| `GET /config.json` | The page's settings: `{name, plan, toolpath, power}` |
| `GET /printer/events` | Server-Sent Events. `state` arrives on each report (about 1 per second) and at least every 5 s. `history` (2 h of heater and part-fan readings) arrives on connect and every minute |
| `GET /printer/state` | The current `state`, once |
| `PUT /printer/alert` | `{"text", "minutes"}`: a message on the page (60 minutes by default). An empty text clears it |
| `PUT /printer/job` | A sliced `.gcode.3mf` as Studio sent it (the Studio uploader), up to 256 MiB. Answers `{file, layers}` |
| `GET /printer/plan` | `?job=<name>&printing=0\|1`: that job's `{job, printing, plan, settings}` from its file |
| `GET /printer/toolpath` | `?job=<name>&printing=0\|1`: that job's `{job, printing, toolpath}` from its file |
| `WS /printer/video` | go2rtc's player socket, relayed. go2rtc's own API stays on loopback |
| `GET /healthz` | `{mqtt, online, pages}` |

The printer's name and model (`state.device`, `{name, model}` or `null`) come from the announcement it broadcasts to UDP port 2021 every few seconds, so the service must be on the printer's subnet to hear it. Elsewhere, set `PRINTER_NAME`; the model is then left out.

The service holds the access code. It is never sent to the page. Anyone who can reach port 8109 can watch the camera, so keep the service on your LAN.

## Development

The page needs no build step. Serve `web/` as static files and use mock mode, which needs no printer and no service:

```sh
python3 -m http.server -d web 8094
```

| URL | Shows |
|---|---|
| `printer.html?mock=1` | A print at 42 %, with every optional feature on |
| `…&printer=<state>` | `printing`, `notice`, `alert`, `runout` (a spool too low to finish), `tall` (a job taller than it is wide), `paused`, `fault`, `failed`, `finish`, `idle`, `offline` or `silent` (no service) |
| `…&config=absent.json` | No extensions: the plain bar, no settings, no overlay, no power |
| `…&boot=0` / `…&boot=loop` | Skip the power-on sequence, or replay it endlessly |
| `…&accent=%23rrggbb` | Another frame colour |

Without `mock`, these URL options override the configuration: `printerfeed`, `printervideo`, `printerplan`, `printertoolpath`, `printeroverlay=0`, `printersharp=0` (the browser's own scaling of the picture), `prom` and `config` (see [`web/config.js`](web/config.js)).

Before you commit, run `tools/check.sh`. It needs the static server above, `node`, `google-chrome` and `pip install websocket-client`. It checks JS syntax, boots the page in headless Chrome in each mock state with no console errors, checks that no text is under 17.4 px, and runs the node and Python unit tests. Take screenshots with `python3 tools/shot.py '<url>' out.png`.

The pictures in this README come from `tools/screenshots.sh`. It uses mock mode with a real clip from an H2S chamber camera in place of the video, and draws that job's toolpath over it (both in [`docs/example/`](docs/example/)). If you change the page's layout or look, run it again and commit the new pictures with your change.

## Troubleshooting

| You see | Cause and fix |
|---|---|
| **NO LINK** · PRINTER SERVICE SILENT | The page has heard nothing from the service for 15 s. Check that `printer_server.py` is running and reachable: `curl http://<host>:8109/healthz` |
| **OFFLINE** · POWERED OFF OR OUT OF REACH | The service can't hold an MQTT session with the printer. Check that the printer is on, and check `PRINTER_HOST` and the access code. The service log says `MQTT down: …` |
| **OFFLINE** · PRINTER NOT REPORTING | MQTT is up but there has been no report for 20 s. Check `PRINTER_SERIAL`, or leave it empty |
| ACQUIRING SIGNAL never clears | go2rtc is not running, or it can't reach the camera on port 322. Check the output of `server/run-go2rtc.sh`. WebRTC needs port 8556 reachable from the browser; otherwise the player falls back to MSE through the service |
| Faults show only a code ("NOT IN BAMBU'S LIST OF FAULT CODES") | Run `server/.venv/bin/python server/update_hms.py` on a machine where Bambu Studio has connected to the printer, then restart the service. If Studio is on another machine, copy `server/hms_en.json` across. Run it again after firmware updates |
| Plain bar and dashed settings | No plan service is configured, or it doesn't know this job |
| Hologram sits off the part | The camera calibration is for an H2S. Refit `CAMERA` in `web/printer.js` with `tools/printer_camera_fit.py` |
| LINK LOST or NO LINK in place of the clock | Prometheus is not answering (power figure only) |

## Credits and licences

3dprinter-dashboard is licensed under the [Apache License 2.0](LICENSE). See [NOTICE](NOTICE).

| Component | Where | Licence |
|---|---|---|
| [three.js](https://threejs.org) r186 | `web/vendor/three/` | MIT ([LICENSE](web/vendor/three/LICENSE)) |
| `video-rtc.js` v1.6.0 from [go2rtc](https://github.com/AlexxIT/go2rtc) v1.9.14, unmodified | `web/vendor/go2rtc/` | MIT ([LICENSE](web/vendor/go2rtc/LICENSE)) |
| [go2rtc](https://github.com/AlexxIT/go2rtc) v1.9.14 binary | Downloaded by `server/bin/fetch-go2rtc.sh` (checksum-pinned), not in the repository | MIT |
| [Antonio](https://github.com/googlefonts/antonioFont) font | `web/fonts/antonio.woff2` | SIL Open Font License 1.1 ([OFL.txt](web/fonts/OFL.txt)) |
| aiohttp, aiomqtt | Installed by pip from `server/requirements.txt` | Apache-2.0 / MIT, BSD |
| Fault descriptions | Generated locally from Bambu Studio's cache by `update_hms.py`, git-ignored, not distributed | Bambu Lab's text |

## Disclaimer

This is an independent project. It is not affiliated with, endorsed by or supported by Bambu Lab. "Bambu Lab" and the printer model names are Bambu Lab's trademarks, used here only to say which printers this works with.
