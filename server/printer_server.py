#!/usr/bin/env python3
"""3dprinter-dashboard: a Bambu Lab printer's live state and camera for the dashboard page.

    GET /                      the page (web/printer.html) and its files from PRINTER_WEB_DIR
    GET /config.json           the page's settings from the environment (Config.client_config)
    GET /printer/events        Server-Sent Events: `state` on each report (about once a second) and at least every
                               HEARTBEAT s; `history` (the last HISTORY_HOURS of temperatures and the part fan) on connect and every
                               HISTORY_EVERY s. `state` = {online, mqtt, ...printer_state.view(), alert, device}:
                               device {name, model} as the printer announces itself on the LAN (announce.py), or null.
    GET /printer/state         the same state, once
    PUT /printer/alert         {"text", "minutes"}: a message for the page; an empty text clears it
    PUT /printer/job           a sliced .gcode.3mf as Bambu Studio sent it (studio/studio_upload.py), for the next job
    GET /printer/plan          ?job=<name>: that job's {plan, settings} from its file (gcode.py), or nulls
    GET /printer/toolpath      ?job=<name>: that job's outer walls from its file, the camera hologram, or null
    WS  /printer/video         go2rtc's player socket for the chamber camera, relayed (go2rtc's API stays on loopback)
    GET /healthz

The PUTs need `Authorization: Bearer <PRINTER_WRITE_TOKEN>` when that variable is set.

The printer is read over its LAN MQTT (TLS :8883, user bblp, the access code). The only message sent is the
request for a full report. Configuration: environment variables or .env (printer_config.py, .env.example).
"""
import argparse
import asyncio
import collections
import contextlib
import hmac
import json
import logging
import os
import ssl
import sys
import time

import aiohttp
import aiomqtt
from aiohttp import web

import announce
import printer_state
from job_files import JobFiles
from printer_config import Config, ConfigError, load_env_file

log = logging.getLogger('3dprinter-dashboard')

MQTT_PORT = 8883
MQTT_RETRY = 5.0       # s between connection attempts
REPORT_STALE = 20.0    # s without a report before the printer counts as offline
HEARTBEAT = 5.0        # s: the longest gap between `state` events
MIN_INTERVAL = 0.5     # s: the shortest gap between `state` events to one client
HISTORY_STEP = 10.0    # s between temperature samples
HISTORY_HOURS = 2
HISTORY_EVERY = 60.0   # s between `history` events
HISTORY_SERIES = ['nozzle', 'bed', 'chamber', 'part']  # each sample: [t, °C, °C, °C, the part-cooling fan's %]
CORS = {'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store'}
INDEX = 'printer.html'
CONFIG = web.AppKey('config', Config)
HUB = web.AppKey('hub', object)
HTTP = web.AppKey('http', aiohttp.ClientSession)
JOBS = web.AppKey('jobs', JobFiles)
MAX_UPLOAD = 256 << 20  # bytes: the largest sliced file taken
MATCH_EVERY = 5.0       # s between looks at which job the printer is running


def load_fault_texts(path):
    """hms_en.json's {hms, error} tables; {} (codes without descriptions) if the file is missing or unreadable."""
    try:
        with open(path) as f:
            data = json.load(f)
        log.info('fault texts: %d HMS codes, %d print errors (ver %s)', len(data['hms']), len(data['error']), data.get('ver'))
        return {'hms': data['hms'], 'error': data['error']}
    except (OSError, ValueError, KeyError, TypeError) as err:
        log.warning('no fault texts from %s: %s', path, err)
        return {}


class Hub:
    """The merged report, when it arrived, and the clients waiting for the next one."""

    def __init__(self, texts=None):
        self.texts = texts or {}
        self.report = {}
        self.report_at = None   # unix s of the last report
        self.mqtt = False       # the MQTT session is up
        self.serial = None      # the printer's serial, configured or learnt from its report topic
        self.history = collections.deque(maxlen=int(HISTORY_HOURS * 3600 / HISTORY_STEP))  # [t, *HISTORY_SERIES]
        self.waiters = set()    # one asyncio.Event per open /printer/events
        self.alert = None       # {'text', 'until'} from PUT /printer/alert
        self.device = None      # {'name', 'model'} as the printer announces itself (announce.py)

    def online(self, now):
        return self.mqtt and self.report_at is not None and now - self.report_at <= REPORT_STALE

    def state(self, now):
        view = printer_state.view(self.report, self.report_at, self.texts)
        alert = self.alert['text'] if self.alert and now < self.alert['until'] else None
        return {'online': self.online(now), 'mqtt': self.mqtt, **view, 'alert': alert, 'device': self.device}

    def on_report(self, payload, now):
        if 'print' not in payload:
            return
        printer_state.merge(self.report, {'print': payload['print']})
        self.report_at = now
        self.notify()

    def notify(self):
        for waiter in self.waiters:
            waiter.set()

    def sample(self, now):
        if not self.online(now):
            return
        view = printer_state.view(self.report, self.report_at)
        temps = view['temps']
        self.history.append([round(now), temps['nozzle']['now'], temps['bed']['now'], temps['chamber']['now'], view['fans']['part']])

    def history_event(self):
        return {'step': HISTORY_STEP, 'series': HISTORY_SERIES, 'samples': list(self.history)}



def report_topic(serial):
    return f'device/{serial or "+"}/report'


def serial_from_topic(topic):
    """'device/<serial>/report' → '<serial>'; None for any other topic."""
    parts = str(topic).split('/')
    return parts[1] if len(parts) == 3 and parts[0] == 'device' and parts[2] == 'report' and parts[1] else None


async def request_full_report(client, serial):
    await client.publish(f'device/{serial}/request', json.dumps({'pushing': {'sequence_id': '0', 'command': 'pushall'}}))


async def mqtt_session(client, hub, serial=None):
    """Read one MQTT session's reports into `hub`. Without a serial, subscribe to every device's report and take
    the serial from the first report's topic; then ask that printer for a full report."""
    serial = serial or hub.serial
    await client.subscribe(report_topic(serial))
    if serial:
        await request_full_report(client, serial)
    async for message in client.messages:
        topic_serial = serial_from_topic(message.topic)
        if topic_serial is None:
            continue
        if serial is None:
            serial = hub.serial = topic_serial
            log.info('printer serial from its report: %s', serial)
            await request_full_report(client, serial)
        elif topic_serial != serial:
            continue
        try:
            payload = json.loads(message.payload)
        except ValueError:
            continue
        if isinstance(payload, dict):
            hub.on_report(payload, time.time())


async def mqtt_loop(hub, config):
    """Hold the printer's MQTT session, reconnecting after MQTT_RETRY s whenever it drops."""
    tls = ssl.create_default_context()
    tls.check_hostname = False       # the printer's certificate is issued by Bambu's own CA to its serial
    tls.verify_mode = ssl.CERT_NONE
    hub.serial = config.serial
    while True:
        try:
            async with aiomqtt.Client(config.host, MQTT_PORT, username='bblp', password=config.access_code(),
                                      tls_context=tls, keepalive=30, timeout=10) as client:
                hub.mqtt = True
                log.info('MQTT up: %s', config.host)
                await mqtt_session(client, hub)
        except (aiomqtt.MqttError, OSError, ConfigError) as err:
            log.warning('MQTT down: %s', err)
        finally:
            hub.mqtt = False
            hub.notify()
        await asyncio.sleep(MQTT_RETRY)


async def history_loop(hub):
    while True:
        hub.sample(time.time())
        await asyncio.sleep(HISTORY_STEP)


def match_job(hub, jobs, now):
    """While the printer runs a job, give it its uploaded file (JobFiles.match)."""
    st = hub.state(now)
    if st['online'] and st['printing'] and not st['job']['system']:
        jobs.match(st['job']['name'], st['job']['layers'], now)


async def job_loop(hub, jobs):
    while True:
        match_job(hub, jobs, time.time())
        await asyncio.sleep(MATCH_EVERY)


def require_token(handler):
    """Reject the request with 401 unless it carries the write token (when one is configured)."""
    async def checked(request):
        token = request.app[CONFIG].write_token
        if token:
            given = request.headers.get('Authorization', '')
            if not hmac.compare_digest(given.encode(), f'Bearer {token}'.encode()):
                return web.json_response({'error': 'unauthorized'}, status=401, headers={'WWW-Authenticate': 'Bearer'})
        return await handler(request)
    return checked


async def state(request):
    return web.json_response(request.app[HUB].state(time.time()), headers=CORS)


async def healthz(request):
    hub = request.app[HUB]
    return web.json_response({'mqtt': hub.mqtt, 'online': hub.online(time.time()), 'pages': len(hub.waiters)}, headers=CORS)


async def client_config(request):
    return web.json_response(request.app[CONFIG].client_config(), headers={'Cache-Control': 'no-store'})


async def index(request):
    path = os.path.join(request.app[CONFIG].web_dir, INDEX)
    if not os.path.isfile(path):
        raise web.HTTPNotFound()
    return web.FileResponse(path)


async def events(request):
    hub = request.app[HUB]
    response = web.StreamResponse(headers={**CORS, 'Content-Type': 'text/event-stream', 'X-Accel-Buffering': 'no'})
    await response.prepare(request)
    waiter = asyncio.Event()
    hub.waiters.add(waiter)

    async def send(event, data):
        await response.write(f'event: {event}\ndata: {json.dumps(data, separators=(",", ":"))}\n\n'.encode())

    try:
        history_at = 0.0
        while True:
            now = time.time()
            if now - history_at >= HISTORY_EVERY:
                await send('history', hub.history_event())
                history_at = now
            await send('state', hub.state(now))
            waiter.clear()
            await asyncio.sleep(MIN_INTERVAL)
            with contextlib.suppress(asyncio.TimeoutError):
                await asyncio.wait_for(waiter.wait(), HEARTBEAT - MIN_INTERVAL)
    except (ConnectionResetError, asyncio.CancelledError, aiohttp.ClientConnectionError):
        pass
    finally:
        hub.waiters.discard(waiter)
    return response


@require_token
async def alert_put(request):
    """{"text", "minutes"} (default 60): shown on the page until it expires; an empty text clears it."""
    try:
        body = await request.json()
        text, minutes = str(body.get('text') or '').strip()[:300], float(body.get('minutes') or 60)
    except (ValueError, TypeError, AttributeError):
        return web.json_response({'error': 'expected {"text": str, "minutes": number}'}, status=400)
    hub = request.app[HUB]
    hub.alert = {'text': text, 'until': time.time() + minutes * 60} if text else None
    log.info('alert: %s', text or '(cleared)')
    hub.notify()
    return web.json_response({'alert': text or None}, headers=CORS)


@require_token
async def job_put(request):
    """The body: a sliced .gcode.3mf. Kept as the newest upload, for the next job the printer starts."""
    jobs = request.app[JOBS]
    os.makedirs(jobs.folder, exist_ok=True)
    part = jobs.path(f'.upload-{os.getpid()}-{id(request)}.part')
    size = 0
    try:
        with open(part, 'wb') as f:
            async for chunk in request.content.iter_chunked(1 << 16):
                size += len(chunk)
                if size > MAX_UPLOAD:
                    return web.json_response({'error': f'larger than {MAX_UPLOAD >> 20} MiB'}, status=413)
                f.write(chunk)
        entry = await asyncio.get_running_loop().run_in_executor(None, jobs.add, part, time.time())
    except ValueError as err:
        return web.json_response({'error': str(err)}, status=400)
    finally:
        with contextlib.suppress(OSError):
            os.remove(part)
    match_job(request.app[HUB], jobs, time.time())  # a job already running when its file arrives
    return web.json_response({'file': entry['file'], 'layers': entry['layers']}, headers=CORS)


async def job_answers(request):
    """(job, printing, the job's answers or None) for GET /printer/plan and /printer/toolpath."""
    job = request.query.get('job', '')
    match_job(request.app[HUB], request.app[JOBS], time.time())
    answers = await asyncio.get_running_loop().run_in_executor(None, request.app[JOBS].answers_for, job) if job else None
    return job, request.query.get('printing') == '1', answers


async def plan_get(request):
    job, printing, answers = await job_answers(request)
    return web.json_response({'job': job, 'printing': printing, 'plan': answers and answers['plan'],
                              'settings': answers and answers['settings']}, headers=CORS)


async def toolpath_get(request):
    job, printing, answers = await job_answers(request)
    return web.json_response({'job': job, 'printing': printing, 'toolpath': answers and answers['toolpath']}, headers=CORS)


async def video(request):
    """Relay the page's player socket (go2rtc's /api/ws protocol: WebRTC signalling, MSE fallback) to go2rtc."""
    socket = web.WebSocketResponse(max_msg_size=0)
    await socket.prepare(request)
    try:
        async with request.app[HTTP].ws_connect(request.app[CONFIG].go2rtc_ws, max_msg_size=0) as upstream:
            async def pump(source, sink):
                async for message in source:
                    if message.type == aiohttp.WSMsgType.TEXT:
                        await sink.send_str(message.data)
                    elif message.type == aiohttp.WSMsgType.BINARY:
                        await sink.send_bytes(message.data)
                    else:
                        return

            tasks = [asyncio.ensure_future(pump(upstream, socket)), asyncio.ensure_future(pump(socket, upstream))]
            _, pending = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
            for task in pending:
                task.cancel()
    except (aiohttp.ClientError, OSError, ConnectionResetError, RuntimeError) as err:
        log.warning('video relay: %s', err)
    finally:
        with contextlib.suppress(Exception):
            await socket.close()
    return socket


def build_app(config=None, hub=None, background=True):
    config = config or Config()
    app = web.Application()
    app[CONFIG] = config
    app[HUB] = hub or Hub(load_fault_texts(config.fault_texts))
    app[JOBS] = JobFiles(config.data_dir)

    async def lifecycle(app):
        app[HTTP] = aiohttp.ClientSession()
        tasks = [asyncio.ensure_future(mqtt_loop(app[HUB], config)), asyncio.ensure_future(history_loop(app[HUB])),
                 asyncio.ensure_future(job_loop(app[HUB], app[JOBS])),
                 asyncio.ensure_future(announce.listen(app[HUB], config.host))] if background else []
        yield
        for task in tasks:
            task.cancel()
        await app[HTTP].close()

    app.cleanup_ctx.append(lifecycle)
    app.add_routes([web.get('/printer/state', state), web.get('/printer/events', events), web.get('/printer/video', video),
                    web.put('/printer/alert', alert_put), web.put('/printer/job', job_put),
                    web.get('/printer/plan', plan_get), web.get('/printer/toolpath', toolpath_get), web.get('/healthz', healthz),
                    web.get('/config.json', client_config), web.get('/', index)])
    if os.path.isdir(config.web_dir):
        app.router.add_static('/', config.web_dir)
    else:
        log.warning('no page served: %s is not a directory (PRINTER_WEB_DIR)', config.web_dir)
    return app


def main():
    ap = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    ap.add_argument('--listen', help='host:port (default: PRINTER_LISTEN, else 0.0.0.0:8109)')
    args = ap.parse_args()
    try:
        load_env_file()
        config = Config()
        config.check_printer()
    except ConfigError as err:
        sys.exit(f'3dprinter-dashboard: {err}')
    args.listen = args.listen or config.listen
    logging.basicConfig(level=logging.INFO, format='%(asctime)s %(levelname)s %(message)s')
    host, _, port = args.listen.rpartition(':')
    web.run_app(build_app(config), host=host or '0.0.0.0', port=int(port), access_log=None, shutdown_timeout=2)


if __name__ == '__main__':
    main()
