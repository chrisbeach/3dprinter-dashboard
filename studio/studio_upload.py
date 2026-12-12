#!/usr/bin/env python3
"""Send the dashboard each job as Bambu Studio sends it to the printer, for the camera hologram, the heat map and the
slicer settings. Run it on the computer Studio runs on. Python 3.8+, standard library only.

    python3 studio_upload.py --dashboard http://<dashboard host>:8109 [--token <PRINTER_WRITE_TOKEN>]

Pressing "Print plate" makes Studio write the sliced plate it sends, `Metadata/.<n>.<m>.3mf`, in the open project's
folder under its temp directory (bamboo_model/). Studio deletes that folder when it closes. This watches for those
files and PUTs each new one to the dashboard's /printer/job, which hands it to the next job the printer starts.

Studio's temp directory is looked for where Studio keeps it on Linux (the Flatpak's, or /tmp), macOS ($TMPDIR) and
Windows (%TEMP%); --studio-tmp names it when it is somewhere else. Options can also come from the environment:
PRINTER_DASHBOARD_URL, PRINTER_WRITE_TOKEN, STUDIO_TMP.
"""
import argparse
import glob
import os
import re
import sys
import tempfile
import time
import urllib.error
import urllib.request

SENT = re.compile(r'^\.\d+\.\d+\.3mf$')  # .2.0.3mf -- not the .2.1_config.3mf written beside it
SETTLE = 1.0          # s a file's size must hold before it is read (Studio may still be writing it)
RECENT = 600          # s: a file already there at start is sent if it is younger than this
RETRY = 30.0          # s between tries of an upload that failed
GIVE_UP = 3600        # s after which a file that will not upload is left


def studio_tmp_dirs(environ=None, uid=None):
    """Where Bambu Studio's bamboo_model/ folder may be, most likely first."""
    env = os.environ if environ is None else environ
    uid = (os.getuid() if hasattr(os, 'getuid') else None) if uid is None else uid
    dirs = []
    if uid is not None:
        dirs.append(f'/run/user/{uid}/.flatpak/com.bambulab.BambuStudio/tmp/bamboo_model')  # Linux, Flatpak
    for var in ('TMPDIR', 'TEMP', 'TMP'):  # macOS, Windows
        if env.get(var):
            dirs.append(os.path.join(env[var], 'bamboo_model'))
    dirs.append(os.path.join(tempfile.gettempdir(), 'bamboo_model'))
    dirs.append('/tmp/bamboo_model')  # Linux, AppImage or a distribution's package
    return list(dict.fromkeys(dirs))


def sent_files(root):
    """{path: (mtime, size)} of the sent files under one bamboo_model/ folder."""
    found = {}
    for path in glob.glob(os.path.join(root, '*', '*', 'Metadata', '.*.3mf')):
        if SENT.match(os.path.basename(path)):
            try:
                st = os.stat(path)
            except OSError:
                continue
            found[path] = (st.st_mtime, st.st_size)
    return found


def upload(path, dashboard, token, timeout=120):
    """PUT the file to the dashboard; returns its answer (bytes). Raises OSError / urllib.error.URLError."""
    with open(path, 'rb') as f:
        body = f.read()
    request = urllib.request.Request(dashboard.rstrip('/') + '/printer/job', data=body, method='PUT',
                                     headers={'Content-Type': 'application/octet-stream'})
    if token:
        request.add_header('Authorization', f'Bearer {token}')
    with urllib.request.urlopen(request, timeout=timeout) as response:
        return response.read()


class Watcher:
    """Sends each sent file once, when its size has settled; retries a failed send for up to GIVE_UP s."""

    def __init__(self, roots, dashboard, token, send=upload, log=print):
        self.roots, self.dashboard, self.token, self.send, self.log = roots, dashboard, token, send, log
        self.done = set()      # (path, mtime) sent, or given up on
        self.seen = {}         # path -> (mtime, size, when that size was first seen)
        self.failed = {}       # (path, mtime) -> (first failure, last try)

    def start(self, now):
        """Mark the files already there as done, but those written in the last RECENT s (a print just sent)."""
        for root in self.roots:
            for path, (mtime, _) in sent_files(root).items():
                if now - mtime > RECENT:
                    self.done.add((path, mtime))

    def poll(self, now):
        for root in self.roots:
            for path, (mtime, size) in sent_files(root).items():
                key = (path, mtime)
                if key in self.done:
                    continue
                last = self.seen.get(path)
                if not last or last[:2] != (mtime, size):
                    self.seen[path] = (mtime, size, now)
                    continue
                if now - last[2] < SETTLE:
                    continue
                failure = self.failed.get(key)
                if failure and now - failure[1] < RETRY:
                    continue
                try:
                    answer = self.send(path, self.dashboard, self.token)
                    self.log(f'sent {path} ({size} bytes): {answer.decode(errors="replace").strip()}')
                    self.done.add(key)
                    self.failed.pop(key, None)
                except (OSError, urllib.error.URLError) as err:
                    if isinstance(err, urllib.error.HTTPError) and err.code in (400, 401, 413):
                        self.log(f'not sent {path}: {err.code} {err.read().decode(errors="replace").strip()}')
                        self.done.add(key)
                        continue
                    first = failure[0] if failure else now
                    if now - first > GIVE_UP:
                        self.log(f'gave up on {path}: {err}')
                        self.done.add(key)
                    else:
                        self.log(f'could not send {path} (will retry): {err}')
                        self.failed[key] = (first, now)


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split('\n\n')[0])
    ap.add_argument('--dashboard', default=os.environ.get('PRINTER_DASHBOARD_URL'),
                    help='the dashboard service, e.g. http://192.168.1.20:8109 (PRINTER_DASHBOARD_URL)')
    ap.add_argument('--token', default=os.environ.get('PRINTER_WRITE_TOKEN'), help='its PRINTER_WRITE_TOKEN, if it has one')
    ap.add_argument('--studio-tmp', default=os.environ.get('STUDIO_TMP'),
                    help="Studio's bamboo_model folder (STUDIO_TMP; default: found)")
    ap.add_argument('--interval', type=float, default=1.0, help='seconds between looks (default 1)')
    ap.add_argument('--once', action='store_true', help='send what is there now (any age) and exit')
    args = ap.parse_args(argv)
    if not args.dashboard:
        ap.error('give --dashboard (or set PRINTER_DASHBOARD_URL)')
    roots = [args.studio_tmp] if args.studio_tmp else studio_tmp_dirs()
    log = lambda text: print(time.strftime('%H:%M:%S'), text, flush=True)
    watcher = Watcher(roots, args.dashboard, args.token, log=log)
    if args.once:
        for root in roots:
            for path in sent_files(root):
                try:
                    log(f'sent {path}: {upload(path, args.dashboard, args.token).decode(errors="replace").strip()}')
                except (OSError, urllib.error.URLError) as err:
                    log(f'could not send {path}: {err}')
        return 0
    log('watching ' + ', '.join(roots) + f' for jobs to send to {args.dashboard}')
    watcher.start(time.time())
    while True:
        watcher.poll(time.time())
        time.sleep(args.interval)


if __name__ == '__main__':
    sys.exit(main())
