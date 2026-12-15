"""A Bambu Lab printer's MQTT report → the state the page draws. Pure: no I/O.

The printer publishes `{"print": {...}}` on device/<serial>/report: the H2S sends the whole status about once a
second, older models only what changed; `merge` folds either into the last full report. `view` picks out what the
page shows, in plain units (°C, %, minutes); labels and colours are the page's. Field names are the
H2S firmware's (01.03).
"""

# gcode_state while a job owns the printer
PRINTING_STATES = ('PREPARE', 'SLICING', 'RUNNING', 'PAUSE')

# stg_cur while the printer has stopped a job itself and waits for someone (firmware stage ids):
# filament run out, front cover, nozzle / bed / chamber temperature, skipped step, AMS lost,
# heatbreak fan, nozzle covered, cutter, first layer, clog. A pause someone asked for is not among them: 16 from the
# screen or the app, 5 and 30 written into the g-code.
FAULT_PAUSE_STAGES = frozenset({6, 17, 20, 21, 23, 26, 27, 28, 32, 33, 34, 35})

# device.airduct.parts[].id >> 4 → which fan it is (the firmware's fan indices); `state` is its duty in percent
AIRDUCT_FANS = {1: 'part', 2: 'aux', 3: 'chamber'}
TRAY_NONE = 255      # ams.tray_now: nothing loaded
TRAY_EXTERNAL = 254  # ...or the external spool
HT_FIRST = 128       # an AMS HT's id, and its one slot's number (an AMS's four are its id * 4 + 0..3)


def merge(report, delta):
    """Fold `delta` into `report` in place: dicts deeply, anything else (lists included) replaced."""
    for key, value in delta.items():
        if isinstance(value, dict) and isinstance(report.get(key), dict):
            merge(report[key], value)
        else:
            report[key] = value
    return report


def num(value):
    """A number from the firmware's mixed types ('44', 30.2, '-38dBm'); None when it isn't one."""
    if isinstance(value, bool) or value is None:
        return None
    if isinstance(value, (int, float)):
        return value
    try:
        return float(value)
    except (TypeError, ValueError):
        digits = ''.join(ch for ch in str(value) if ch in '-.0123456789')
        try:
            return float(digits)
        except ValueError:
            return None


def unpack(value):
    """The H2 firmware packs a heater's reading and its target into one int: low 16 bits now, high 16 the target."""
    v = num(value)
    if v is None:
        return None, None
    v = int(v)
    return v & 0xFFFF, v >> 16


def _temps(p):
    device = p.get('device') or {}
    chamber_now, chamber_target = unpack(((device.get('ctc') or {}).get('info') or {}).get('temp'))
    return {
        'nozzle': {'now': num(p.get('nozzle_temper')), 'target': num(p.get('nozzle_target_temper'))},
        'bed': {'now': num(p.get('bed_temper')), 'target': num(p.get('bed_target_temper'))},
        'chamber': {'now': chamber_now, 'target': chamber_target},
    }


def _fans(p):
    """Each fan's duty in percent: the air duct's parts (H2), else the older 0–15 gear fields."""
    fans = {'part': None, 'aux': None, 'chamber': None}
    parts = (((p.get('device') or {}).get('airduct') or {}).get('parts')) or []
    for part in parts:
        name = AIRDUCT_FANS.get(int(num(part.get('id')) or 0) >> 4)
        if name and num(part.get('state')) is not None:
            fans[name] = int(num(part['state']))
    for name, field in (('part', 'cooling_fan_speed'), ('aux', 'big_fan1_speed'), ('chamber', 'big_fan2_speed')):
        gear = num(p.get(field))
        if fans[name] is None and gear is not None:
            fans[name] = round(gear / 15 * 100)
    return fans


def _colour(rgba):
    """'RRGGBBAA' → '#rrggbb'; None for no colour (an empty tray reads 00000000)."""
    if not isinstance(rgba, str) or len(rgba) < 6 or rgba.upper().endswith('00') and len(rgba) == 8:
        return None
    return '#' + rgba[:6].lower()


def _tray(tray, slot):
    material = tray.get('tray_type') or ''
    if not material:
        return {'slot': slot, 'empty': True}
    remain, grams, weight = num(tray.get('remain')), num(tray.get('remain_g')), num(tray.get('tray_weight'))
    known = remain is not None and remain >= 0  # −1: a spool without a tag, whose AMS cannot tell
    if not known or grams is None or grams < 0:
        grams = None
    elif weight and weight > 0:
        # the AMS's two estimates of what is left can disagree (a 500 g spool read 43% and 433 g): the fewer grams
        grams = min(grams, round(remain / 100 * weight))
    return {
        'slot': slot, 'empty': False, 'material': material,
        'name': tray.get('tray_sub_brands') or material,
        'colour': _colour(tray.get('tray_color')),
        'remain': int(remain) if known else None,
        'grams': grams,  # what is left, in grams: the AMS's own estimate
    }


def _slot(n):
    """A slot's number as the printer gives it (an AMS's 0–63, an AMS HT's 128–254, the external spool's 254), or None
    for anything else (65535: a filament the job does not map to a slot)."""
    return int(n) if n is not None and (0 <= n < 64 or HT_FIRST <= n <= TRAY_EXTERNAL) else None


def _ams(p):
    block = p.get('ams') or {}
    now = num(block.get('tray_now'))
    active = None if now is None or int(now) == TRAY_NONE else int(now)
    units = []
    for unit in block.get('ams') or []:
        index = int(num(unit.get('id')) or 0)
        first = index if index >= HT_FIRST else index * 4  # an AMS HT (ids from 128) has one slot, numbered as the unit
        units.append({
            'id': index,
            'humidity': num(unit.get('humidity_raw')),  # % RH (`humidity` is the 1–5 icon level)
            'temp': num(unit.get('temp')),
            'drying': (num(unit.get('dry_time')) or 0) > 0,
            'dry_minutes': num(unit.get('dry_time')) or 0,
            'trays': [_tray(t, first + int(num(t.get('id')) or 0)) for t in unit.get('tray') or []],
        })
    external = [_tray(t, TRAY_EXTERNAL) for t in p.get('vir_slot') or []]
    mapping = [_slot(num(m)) for m in p.get('mapping') or []]
    return {'active': active, 'units': units, 'external': external[0] if external else None,
            'mapping': mapping}  # the job's filaments (its T0, T1...) → the slots that feed them, None for one unmapped


def hms_code(attr, code):
    """An HMS entry as the wiki spells it: 0300-1200-0002-0001."""
    return f'{attr >> 16:04X}-{attr & 0xFFFF:04X}-{code >> 16:04X}-{code & 0xFFFF:04X}'


def _faults(p):
    faults = []
    for h in p.get('hms') or []:
        attr, code = num(h.get('attr')), num(h.get('code'))
        if attr is not None and code is not None:
            faults.append(hms_code(int(attr), int(code)))
    error = num(p.get('print_error'))
    if error:
        faults.append(f'{int(error) >> 16:04X}-{int(error) & 0xFFFF:04X}')
    return faults


def fault_pause(p):
    """The printer has stopped the job itself over a fault and waits for someone: paused with the job's own error
    raised (`print_error`), or in one of the firmware's fault-pause stages. A pause someone asked for is not one, nor
    is an HMS notice alone — the AMS's drying-power notice stands through healthy prints, and through a pause by
    hand. (An H2S's AI pile-up pause reads PAUSE, print_error 0300-800A, stg_cur 0.)"""
    if p.get('gcode_state') != 'PAUSE':
        return False
    stage = num(p.get('stg_cur'))
    return bool(num(p.get('print_error'))) or (stage is not None and int(stage) in FAULT_PAUSE_STAGES)


def fault_key(code):
    """A fault as _faults spells it → its code in Bambu's list (hms_en.json): the HMS form without its dashes and with
    the attr's low byte zeroed, as Bambu Studio looks it up (0700-2501-0002-0001 → 0700250000020001); the print
    error's two groups joined (0500-8051 → 05008051)."""
    digits = code.replace('-', '').upper()
    return digits[:6] + '00' + digits[8:] if len(digits) == 16 else digits


def fault_text(faults, texts):
    """{code: Bambu's description} for each of `faults` (_faults' codes) that `texts` ({hms, error}: hms_en.json's
    lists) describes; a code it doesn't know is left out."""
    out = {}
    for code in faults:
        table = (texts or {}).get('hms' if code.count('-') == 3 else 'error') or {}
        text = table.get(fault_key(code))
        if text:
            out[code] = text
    return out


def view(report, at, texts=None):
    """The screen's state from the merged report (`{"print": {...}}`); `at` = when the printer last reported (unix s);
    `texts` = Bambu's descriptions of the fault codes (hms_en.json), for `fault_text`."""
    p = report.get('print') or {}
    state = p.get('gcode_state') or 'UNKNOWN'
    layers = num(p.get('total_layer_num'))
    faults = _faults(p)
    return {
        'at': at,
        'printing': state in PRINTING_STATES,
        'job': {
            'state': state,
            'name': p.get('subtask_name') or '',
            'system': p.get('print_type') == 'system',  # the printer's own routine (a calibration), not a sliced job
            'percent': num(p.get('mc_percent')),
            'layer': num(p.get('layer_num')),
            'layers': layers if layers else None,
            'remaining': num(p.get('mc_remaining_time')),  # minutes
            'stage': num(p.get('stg_cur')),
            'speed': num(p.get('spd_lvl')),
            'fault_pause': fault_pause(p),  # stopped by the printer over a fault, waiting for someone
        },
        'temps': _temps(p),
        'fans': _fans(p),
        'ams': _ams(p),
        'nozzle': {'diameter': num(p.get('nozzle_diameter')), 'type': p.get('nozzle_type') or ''},
        'wifi': num(p.get('wifi_signal')),
        'faults': faults,
        'fault_text': fault_text(faults, texts),  # {code: what Bambu says it means}, for the codes its list knows
    }
