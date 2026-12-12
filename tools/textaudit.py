#!/usr/bin/env python3
"""Every piece of rendered text on a page, with its effective size in CSS px — the small-type audit (nothing too small
to read on a wall screen).

    python3 tools/textaudit.py 'http://127.0.0.1:8094/printer.html?mock=1' [more urls] [--under 19] [--wait 5] [--port 9397]

Prints one line per distinct (tag/class, size) under the floor with a sample text and a count, smallest first; `--all`
prints every size. `--fail` exits 1 when anything under the floor remains whose selector matches none of `--allow`
(selector substrings). DOM text: the parent's computed font-size. SVG <text>: its font-size × the SVG's CSS px per
viewBox unit (a chart's viewBox is scaled to its slot). Hidden text (display none, zero box, opacity 0 up the tree) is
skipped. Needs a server on web/ and google-chrome on PATH (tools/cdp.py).
"""
import argparse, json, sys

from cdp import chrome

JS = r"""
(() => {
  const out = [];
  const visible = (el) => { const r = el.getBoundingClientRect(); if (r.width < 1 || r.height < 1) return false;
    for (let e = el; e; e = e.parentElement) { const cs = getComputedStyle(e); if (cs.display === 'none' || cs.visibility === 'hidden' || +cs.opacity === 0) return false; } return true; };
  const name = (el) => { const parts = []; for (let e = el, n = 0; e && n < 3; e = e.parentElement, n++) { parts.unshift(e.tagName.toLowerCase() + (e.id ? '#' + e.id : '') + (e.classList.length ? '.' + [...e.classList].slice(0, 2).join('.') : '')); } return parts.join(' > '); };
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n; (n = walker.nextNode());) {
    const s = n.textContent.replace(/\s+/g, ' ').trim(); if (!s) continue;
    const el = n.parentElement; if (!el || el.closest('svg') || ['SCRIPT', 'STYLE', 'TITLE'].includes(el.tagName)) continue;
    if (!visible(el)) continue;
    out.push({ sel: name(el), px: parseFloat(getComputedStyle(el).fontSize), text: s.slice(0, 40) });
  }
  for (const t of document.querySelectorAll('svg text')) {
    const svg = t.ownerSVGElement; if (!svg || !visible(t)) continue;
    const s = t.textContent.replace(/\s+/g, ' ').trim(); if (!s) continue;
    const vb = svg.viewBox.baseVal, r = svg.getBoundingClientRect();
    const k = vb && vb.width ? r.width / vb.width : 1;
    const fs = parseFloat(t.getAttribute('font-size') || getComputedStyle(t).fontSize);
    out.push({ sel: name(t), px: Math.round(fs * k * 10) / 10, text: s.slice(0, 40), svg: true });
  }
  return out;
})()
"""


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('urls', nargs='+')
    ap.add_argument('--under', type=float, default=19)
    ap.add_argument('--all', action='store_true')
    ap.add_argument('--fail', action='store_true', help='exit 1 if any text under the floor is not allowed')
    ap.add_argument('--allow', default='', help='comma-separated selector substrings exempt from --fail')
    ap.add_argument('--wait', type=float, default=5)
    ap.add_argument('--port', type=int, default=9397)
    ap.add_argument('--size', default='1920,1080')
    a = ap.parse_args()
    allow = [x for x in a.allow.split(',') if x]
    bad = 0
    with chrome(a.port, a.size) as cdp:
        cdp.call('Page.enable')
        for url in a.urls:
            cdp.call('Page.navigate', {'url': url})
            cdp.pump(a.wait)
            res = cdp.call('Runtime.evaluate', {'expression': JS, 'returnByValue': True})
            items = res.get('result', {}).get('value') or []
            groups = {}
            for it in items:
                if not a.all and it['px'] >= a.under: continue
                g = groups.setdefault((it['px'], it['sel']), {'n': 0, 'text': it['text']})
                g['n'] += 1
            print(f"== {url}  ({len(items)} texts, {sum(g['n'] for g in groups.values())} under {a.under})")
            for (px, sel), g in sorted(groups.items()):
                flag = '' if px >= a.under or any(x in sel for x in allow) else '  <-- under the floor'
                if flag: bad += 1
                print(f"  {px:5.1f}px ×{g['n']:<3} {sel:<70} e.g. {g['text']!r}{flag}")
            sys.stdout.flush()
    if a.fail and bad:
        print(f'SMALL TEXT: {bad} kind(s) under {a.under}px'); sys.exit(1)


if __name__ == '__main__':
    main()
