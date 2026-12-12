#!/usr/bin/env python3
"""Faithful headless screenshots of the page over CDP (real time, not virtual time).

    python3 tools/shot.py 'http://127.0.0.1:8094/printer.html?mock=1' out.png [--wait 6] [--port 9231]
    python3 tools/shot.py '<url>' out.png --frames 20 --interval 0.2      # out.png, out_1.png, … for an animation
    python3 tools/shot.py '<url>' out.png --frames 80 --interval 0 --frame-eval '<js using i>'  # e.g. step a clip

Chrome's --screenshot/--virtual-time-budget captures after a handful of animation frames,
before the eased materials settle; this drives a real headless browser, waits, and grabs the
frame. Prints one JSON line — the page's `window.__probe` and an element #fps's text if the page
sets them (diagnostics), its href, whether it booted (`ready`: `window.__dashboard` is set), and `errors`: every uncaught exception and console.error
seen from navigation to capture. Needs `websocket-client` (pip --user) and google-chrome
(non-snap) on PATH.
"""
import argparse, base64, json, os, time

from cdp import chrome


def console_error(msg):
    """An uncaught exception or console.error event as one line of text; None for any other event."""
    p = msg.get('params', {})
    if msg['method'] == 'Runtime.exceptionThrown':
        d = p['exceptionDetails']
        text = d.get('exception', {}).get('description') or d.get('text', '')
        return f"{text.splitlines()[0] if text else 'exception'} ({d.get('url', '')}:{d.get('lineNumber', 0) + 1})"
    if msg['method'] == 'Runtime.consoleAPICalled' and p.get('type') == 'error':
        return ' '.join(str(a.get('value', a.get('description', ''))) for a in p.get('args', []))
    return None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('url'); ap.add_argument('out')
    ap.add_argument('--wait', type=float, default=6.0)
    ap.add_argument('--port', type=int, default=9231)
    ap.add_argument('--size', default='1920,1080')
    ap.add_argument('--eval', default='', help='JS to run after the wait, before capture (diagnostics)')
    ap.add_argument('--frames', type=int, default=1, help='capture N frames (out, out_1, …) --interval apart')
    ap.add_argument('--interval', type=float, default=0.4)
    ap.add_argument('--frame-eval', default='', help='JS run (awaited) before each frame, with `i` the frame index (e.g. seek a clip)')
    a = ap.parse_args()

    errors = []

    def on_event(msg):
        line = console_error(msg)
        if line is not None:
            errors.append(line)

    with chrome(a.port, a.size, on_event) as cdp:
        cdp.call('Runtime.enable')
        cdp.call('Network.enable')
        cdp.call('Network.setCacheDisabled', {'cacheDisabled': True})
        cdp.call('Page.enable')
        cdp.call('Page.navigate', {'url': a.url})
        cdp.pump(a.wait)
        if a.eval:
            cdp.call('Runtime.evaluate', {'expression': a.eval, 'awaitPromise': True})
            cdp.pump(0.5)
        state = cdp.call('Runtime.evaluate', {'expression': 'JSON.stringify({probe: window.__probe, href: location.href, fps: document.getElementById("fps")?.textContent, ready: !!window.__dashboard})', 'returnByValue': True})
        report = json.loads(state.get('result', {}).get('value') or '{}')
        report['errors'] = errors
        print(json.dumps(report, separators=(',', ':'), ensure_ascii=False))
        for i in range(a.frames):
            if a.frame_eval:
                cdp.call('Runtime.evaluate', {'expression': f'(async (i) => {{ {a.frame_eval} }})({i})', 'awaitPromise': True})
            shot = cdp.call('Page.captureScreenshot', {'format': 'png'})
            out = a.out if i == 0 else a.out.replace('.png', f'_{i}.png')
            with open(out, 'wb') as f:
                f.write(base64.b64decode(shot['data']))
            print('wrote', out, os.path.getsize(out), 'bytes')
            if i + 1 < a.frames:
                time.sleep(a.interval)


if __name__ == '__main__':
    main()
