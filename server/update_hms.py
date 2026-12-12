#!/usr/bin/env python3
"""Write hms_en.json, Bambu's descriptions of the printer's fault codes, from Bambu Studio's cache.

    python3 server/update_hms.py [--model 093 | --serial <serial>] [--studio <Bambu Studio config dir>] [--out FILE]

Bambu Studio downloads the texts of every HMS code (`device_hms`) and print error (`device_error`) for each printer
model it has talked to into its config's hms/cloud/, and keeps a bundled copy in hms/local/. Files are named by the
model's serial prefix (the first three characters of the serial; H2S: 093). The model is --model, else the prefix of
--serial or PRINTER_SERIAL, else the only model in the cache. The newer of the two copies (by `ver`) is trimmed to
{code: text} and written beside this script, where printer_server.py reads it. The file is Bambu's text: it is not
part of this repository. Run it again after a firmware update.
"""
import argparse
import glob
import json
import os
import sys

from printer_config import ConfigError, load_env_file

HERE = os.path.dirname(os.path.abspath(__file__))


def studio_dirs():
    """Bambu Studio's config directory on each platform, most likely first."""
    if sys.platform == 'win32':
        return [os.path.join(os.environ.get('APPDATA', os.path.expanduser('~/AppData/Roaming')), 'BambuStudio')]
    if sys.platform == 'darwin':
        return [os.path.expanduser('~/Library/Application Support/BambuStudio')]
    config = os.environ.get('XDG_CONFIG_HOME') or os.path.expanduser('~/.config')
    return [os.path.join(config, 'BambuStudio'),                                    # native, AppImage
            os.path.expanduser('~/.var/app/com.bambulab.BambuStudio/config/BambuStudio')]  # flatpak


def trim(data, model):
    """Studio's file → {model, ver, hms: {ecode: text}, error: {ecode: text}} (sorted, one line of text each)."""
    out = {'model': model, 'ver': data.get('ver')}
    for key, section in (('hms', 'device_hms'), ('error', 'device_error')):
        rows = (data.get('data') or {}).get(section, {}).get('en') or []
        texts = {r['ecode'].upper(): ' '.join(r.get('intro', '').split()) for r in rows if r.get('ecode')}
        out[key] = {code: text for code, text in sorted(texts.items()) if text}
    return out


def cached_models(studio, where='cloud'):
    """The model prefixes with an hms_en_<model>.json under hms/<where>/."""
    names = glob.glob(os.path.join(studio, 'hms', where, 'hms_en_*.json'))
    return sorted(os.path.basename(n)[len('hms_en_'):-len('.json')] for n in names)


def pick_model(studio, model=None, serial=None):
    """--model, else the serial's prefix, else the only model Studio has downloaded; SystemExit if none of these."""
    if model:
        return model
    if serial:
        return serial[:3]
    found = cached_models(studio)
    if len(found) == 1:
        return found[0]
    listed = ', '.join(found) or 'none'
    raise SystemExit(f'which printer model? pass --model or --serial (downloaded under {studio}/hms/cloud: {listed})')


def newest(studio, model):
    """(path, data) of the newer of Studio's downloaded and bundled files for `model` (by `ver`); None if neither."""
    best = None
    for where in ('cloud', 'local'):
        path = os.path.join(studio, 'hms', where, f'hms_en_{model}.json')
        if not os.path.exists(path):
            continue
        with open(path) as f:
            data = json.load(f)
        if best is None or (data.get('ver') or 0) > (best[1].get('ver') or 0):
            best = (path, data)
    return best


def main():
    try:
        load_env_file()
    except ConfigError as err:
        raise SystemExit(err)
    ap = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    ap.add_argument('--model', help="the printer's serial prefix, e.g. 093 for the H2S")
    ap.add_argument('--serial', default=os.environ.get('PRINTER_SERIAL'), help='the printer serial (default: PRINTER_SERIAL)')
    ap.add_argument('--studio', help="Bambu Studio's config directory (default: the platform's usual places)")
    ap.add_argument('--out', default=os.path.join(HERE, 'hms_en.json'))
    a = ap.parse_args()
    candidates = [os.path.expanduser(a.studio)] if a.studio else studio_dirs()
    studio = next((d for d in candidates if os.path.isdir(os.path.join(d, 'hms'))), None)
    if not studio:
        raise SystemExit(f"no Bambu Studio cache in {' or '.join(candidates)}: open Bambu Studio with the printer connected, or pass --studio")
    model = pick_model(studio, a.model, a.serial)
    found = newest(studio, model)
    if not found:
        raise SystemExit(f'no hms_en_{model}.json under {studio}/hms: open Bambu Studio with the printer connected first')
    path, data = found
    out = trim(data, model)
    with open(a.out, 'w', encoding='utf-8') as f:
        json.dump(out, f, indent=0, ensure_ascii=False)
        f.write('\n')
    print(f"{a.out}: {len(out['hms'])} HMS codes, {len(out['error'])} print errors, ver {out['ver']} (from {path})")


if __name__ == '__main__':
    main()
