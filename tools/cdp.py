"""Headless Chrome over the DevTools protocol, shared by tools/shot.py and tools/textaudit.py: launch a throwaway
browser, attach to its page, send commands and hand every event to the caller. Needs `websocket-client` (pip --user)
and google-chrome (non-snap) on PATH.
"""
import json, shutil, subprocess, tempfile, time, urllib.request
from contextlib import contextmanager

import websocket


class Cdp:
    """One page's DevTools socket. Every event read — while waiting for a reply or in pump() — goes to `on_event`."""

    def __init__(self, url, on_event=None):
        self.ws = websocket.create_connection(url, suppress_origin=True)
        self.n = 0
        self.on_event = on_event or (lambda msg: None)

    def send(self, method, params=None):
        """Send a command without waiting for its reply; returns its id."""
        self.n += 1
        self.ws.send(json.dumps({'id': self.n, 'method': method, 'params': params or {}}))
        return self.n

    def call(self, method, params=None):
        """Send a command and wait for its reply."""
        _id = self.send(method, params)
        while True:
            msg = json.loads(self.ws.recv())
            if msg.get('id') == _id:
                return msg.get('result', msg)
            if 'method' in msg:
                self.on_event(msg)

    def pump(self, seconds):
        """Read events for `seconds` of real time (the page keeps running meanwhile)."""
        end = time.time() + seconds
        self.ws.settimeout(0.05)
        try:
            while time.time() < end:
                try:
                    msg = json.loads(self.ws.recv())
                except websocket.WebSocketTimeoutException:
                    continue
                if 'method' in msg:
                    self.on_event(msg)
        finally:
            self.ws.settimeout(None)


@contextmanager
def chrome(port, size='1920,1080', on_event=None):
    """A fresh headless Chrome on `port` (any left over there is killed first) with a temporary profile, yielding
    a Cdp attached to its blank page. Raises if Chrome never offers a page."""
    subprocess.run(f"pgrep -f '[r]emote-debugging-port={port}' | xargs -r kill", shell=True)
    time.sleep(0.5)
    profile = tempfile.mkdtemp(prefix='dashboard-cdp-')
    proc = subprocess.Popen([
        'google-chrome', '--headless=new', f'--remote-debugging-port={port}', '--remote-allow-origins=*',
        f'--user-data-dir={profile}', '--no-first-run', '--mute-audio', '--autoplay-policy=no-user-gesture-required', '--hide-scrollbars',
        '--enable-unsafe-swiftshader',  # WebGL (the overlay) in headless Chrome, which no longer falls back to it unasked
        f'--window-size={size}', 'about:blank',
    ], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    cdp = None
    try:
        page = None
        for _ in range(50):
            try:
                targets = json.load(urllib.request.urlopen(f'http://127.0.0.1:{port}/json'))
                page = next(t for t in targets if t['type'] == 'page')
                break
            except Exception:
                time.sleep(0.2)
        if page is None:
            raise RuntimeError(f'headless Chrome offered no page on port {port} within 10 s')
        cdp = Cdp(page['webSocketDebuggerUrl'], on_event)
        yield cdp
    finally:
        if cdp:
            cdp.ws.close()
        proc.kill()
        shutil.rmtree(profile, ignore_errors=True)
