"""What the page draws of a job, read from the sliced file Bambu Studio sent the printer (a .gcode.3mf).

Pure functions of the file's bytes, no I/O; `read_sent` opens the 3MF zip.

  walls(gcode)     the job's outer walls, thinned into bands: the camera hologram (GET /printer/toolpath)
  finish(gcode)    where the end g-code leaves the plate as it turns the heaters off: the hologram after the last layer
  plan(gcode)      when each layer starts, from the slicer's countdown: the progress bar's heat map (GET /printer/plan)
  filament_use(gcode)  how many grams of each filament the job has used by each layer's start: the spools' forecast
  slowness(plan)   each layer's place on the heat map's scale
  settings(...)    the key slicer settings: the page's SLICED AS chips (GET /printer/plan)

The g-code is the one account of the print that is exactly right: where on the plate each object sits, how tall it
is, what the slicer made of it. Its outer walls (Studio's `Outer wall` and `Overhang wall` features, holes included)
are the outside of the part, so they are what is drawn.
"""
import bisect
import collections
import math
import re
import xml.etree.ElementTree as ET
import zipfile

# ---- the hologram: outer walls

WALL_FEATURES = ('Outer wall', 'Overhang wall')
TOLERANCE = 0.08        # mm a simplified loop may stray from the wall
MIN_STEP = 0.8          # mm: the thinnest band (a 0.2 mm job still gets 4 layers a band)
BANDS = 160             # bands to aim for on a tall job
BUDGET = 90_000         # points in all, at most
ARC_STEP = math.radians(8)  # an arc (G2/G3) is drawn as chords this many radians apart
QUANTUM = 100           # coordinates are sent in hundredths of a millimetre

_FEATURE = '; FEATURE: '
_Z_HEIGHT = '; Z_HEIGHT: '
_LAYER_HEIGHT = '; LAYER_HEIGHT: '
_WORD = re.compile(r'([XYZEIJR])(-?[\d.]+)')
_OUTER_LINE = re.compile(r'^; outer_wall_line_width = ([\d.]+)', re.M)


class Layer:
    """One printed layer: its top (z, mm), how deep it is, its outer-wall loops [[(x, y)...]]."""
    __slots__ = ('z', 'height', 'loops')

    def __init__(self, z, height):
        self.z, self.height, self.loops = z, height, []


def _arc(x0, y0, x1, y1, i, j, clockwise):
    """The chord points of an arc from (x0, y0) to (x1, y1) about (x0 + i, y0 + j), the end included."""
    cx, cy = x0 + i, y0 + j
    r = math.hypot(i, j)
    a0, a1 = math.atan2(y0 - cy, x0 - cx), math.atan2(y1 - cy, x1 - cx)
    sweep = a1 - a0
    if clockwise and sweep >= 0:
        sweep -= 2 * math.pi
    elif not clockwise and sweep <= 0:
        sweep += 2 * math.pi
    n = max(1, int(abs(sweep) / ARC_STEP))
    return [(cx + r * math.cos(a0 + sweep * k / n), cy + r * math.sin(a0 + sweep * k / n)) for k in range(1, n)] + [(x1, y1)]


def parse_layers(gcode):
    """Sliced g-code (text) -> [Layer], one per `; Z_HEIGHT:`, with its outer-wall loops."""
    layers, layer = [], None
    wall = False
    x = y = 0.0
    absolute = True
    path = None  # the loop being drawn: extruding moves in a wall, end to end

    def close():
        nonlocal path
        if path and len(path) > 1 and layer is not None:
            layer.loops.append(path)
        path = None

    for line in gcode.splitlines():
        if not line:
            continue
        head = line[0]
        if head == ';':
            if line.startswith(_FEATURE):
                close()
                wall = line[len(_FEATURE):].strip() in WALL_FEATURES
            elif line.startswith(_Z_HEIGHT):
                close()
                layer = Layer(float(line[len(_Z_HEIGHT):]), 0.0)
                layers.append(layer)
            elif line.startswith(_LAYER_HEIGHT) and layer is not None and not layer.height:
                layer.height = float(line[len(_LAYER_HEIGHT):])
            continue
        if head != 'G':
            continue
        code = line.split(';', 1)[0].split(None, 1)
        op = code[0]
        if op == 'G90':
            absolute = True
            continue
        if op == 'G91':
            absolute = False
            continue
        if op not in ('G0', 'G1', 'G2', 'G3') or len(code) < 2:
            continue
        words = dict(_WORD.findall(code[1]))
        if 'X' not in words and 'Y' not in words:
            continue  # a Z move, a retraction, a feed rate
        nx = float(words.get('X', 0 if not absolute else x))
        ny = float(words.get('Y', 0 if not absolute else y))
        if not absolute:
            nx, ny = x + nx, y + ny
        if wall and float(words.get('E', 0)) > 0:
            if path is None:
                path = [(x, y)]
            if op in ('G2', 'G3') and ('I' in words or 'J' in words):
                path.extend(_arc(x, y, nx, ny, float(words.get('I', 0)), float(words.get('J', 0)), op == 'G2'))
            else:
                path.append((nx, ny))
        else:
            close()
        x, y = nx, ny
    close()
    for i, l in enumerate(layers):  # a layer whose height went unsaid: the gap from the one below
        if not l.height:
            l.height = l.z - (layers[i - 1].z if i else 0.0)
    return layers


def simplify(points, tolerance):
    """Douglas-Peucker: the fewest of `points` (in order, ends kept) within `tolerance` of them all."""
    if len(points) < 3:
        return list(points)
    keep = [False] * len(points)
    keep[0] = keep[-1] = True
    stack = [(0, len(points) - 1)]
    while stack:
        a, b = stack.pop()
        (ax, ay), (bx, by) = points[a], points[b]
        dx, dy = bx - ax, by - ay
        norm = math.hypot(dx, dy)
        worst, at = -1.0, -1
        for k in range(a + 1, b):
            px, py = points[k]
            d = abs(dy * (px - ax) - dx * (py - ay)) / norm if norm > 1e-9 else math.hypot(px - ax, py - ay)
            if d > worst:
                worst, at = d, k
        if worst > tolerance:
            keep[at] = True
            stack.append((a, at))
            stack.append((at, b))
    return [p for p, k in zip(points, keep) if k]


def _bands(layers, step):
    """[(first, last)] indices of the layers each band spans: runs at least `step` mm deep."""
    bands, first = [], None
    for i, l in enumerate(layers):
        if first is None:
            first = i
        bottom = layers[first].z - layers[first].height
        if l.z - bottom >= step - 1e-6:
            bands.append((first, i))
            first = None
    if first is not None:
        bands.append((first, len(layers) - 1))
    return bands


def walls(gcode):
    """Sliced g-code (bytes or text) -> the job's walls for the page, or None when it has no outer walls:
    {"layers": [each layer's top z, mm], "bounds": [x0, y0, z0, x1, y1, z1] (mm),
     "quantum": QUANTUM, "bands": [{"z0", "z1", "loops": [[x, y, x, y...] in 1/QUANTUM mm]}],
     "size": [width, depth, height] (mm): the part as Studio measures it, "finish": finish(gcode)}.

    `bounds` run along the middle of the outer walls, where the nozzle goes; the part's own faces are half a wall
    line further out on each side, so `size` adds one outer-wall line width (`outer_wall_line_width`) across.

    A tall part has hundreds of layers and a quarter of a million wall moves, too many to send a page, so the walls
    are thinned into bands: runs of layers `step` mm or so deep, each drawn with the loops of the layer at its middle,
    every loop simplified to within TOLERANCE mm. The step grows until the whole stays under BUDGET points."""
    if isinstance(gcode, bytes):
        gcode = gcode.decode('utf-8', 'replace')
    layers = parse_layers(gcode)
    walled = [l for l in layers if l.loops]
    if not walled:
        return None
    top = walled[-1].z
    step = max(MIN_STEP, top / BANDS)
    cache = {}
    while True:
        picked = []
        for first, last in _bands(walled, step):
            middle = (first + last) // 2
            if middle not in cache:
                cache[middle] = [s for s in (simplify(loop, TOLERANCE) for loop in walled[middle].loops) if len(s) > 1]
            picked.append((walled[first].z - walled[first].height, walled[last].z, cache[middle]))
        points = sum(len(loop) for _, _, loops in picked for loop in loops)
        if points <= BUDGET or step > top:
            break
        step *= 1.4
    xs = [p[0] for l in walled for loop in l.loops for p in loop]
    ys = [p[1] for l in walled for loop in l.loops for p in loop]
    line = _OUTER_LINE.search(gcode)
    line = float(line.group(1)) if line else 0.0
    return {
        'layers': [round(l.z, 3) for l in layers],
        'bounds': [round(min(xs), 2), round(min(ys), 2), round(walled[0].z - walled[0].height, 3),
                   round(max(xs), 2), round(max(ys), 2), round(top, 3)],
        'quantum': QUANTUM,
        'bands': [{'z0': round(z0, 3), 'z1': round(z1, 3),
                   'loops': [[round(c * QUANTUM) for p in loop for c in p] for loop in loops]}
                  for z0, z1, loops in picked if loops],
        'size': [round(max(xs) - min(xs) + line, 2), round(max(ys) - min(ys) + line, 2),
                 round(top - (walled[0].z - walled[0].height), 2)],
        'finish': finish(gcode),
    }


_HEATER_OFF = {'M140': 'bed', 'M104': 'nozzle', 'M190': 'bed', 'M109': 'nozzle'}


def finish(gcode):
    """Sliced g-code (text) -> where its end g-code leaves the plate, step by step, as it turns the heaters off:
    [{"heater": "bed" | "nozzle", "z": mm}] in the order the g-code turns them off (each heater's first time after
    the last layer starts), `z` the height the plate rests at from then until the next heater goes off, or the end.

    The printer reports neither the plate's height nor the g-code line it is on, but it does report each heater's
    target, and the end g-code turns the heaters off as it lowers the plate: an H2S lowers it 10 mm and turns the bed
    off, then turns the nozzle off and lowers it about half the job's height again (its end g-code says how far,
    from the job's height), where it stays for the minutes the air purification runs. So the page, seeing a heater
    go off after the last layer, knows how far down the plate now is."""
    start = gcode.rfind(_Z_HEIGHT)
    if start < 0:
        return []
    head = gcode[start + len(_Z_HEIGHT):].split('\n', 1)[0]
    try:
        z = float(head)  # the last layer's top: where the nozzle is when the end g-code starts
    except ValueError:
        z = None
    absolute, steps = True, []
    for line in gcode[start:].splitlines():
        words = line.split(';', 1)[0].split()
        if not words:
            continue
        op = words[0].upper()
        if op == 'G90':
            absolute = True
        elif op == 'G91':
            absolute = False
        elif op in ('G0', 'G1', 'G2', 'G3'):
            for w in words[1:]:
                if w[:1].upper() == 'Z':
                    try:
                        v = float(w[1:])
                    except ValueError:
                        continue
                    z = v if absolute or z is None else z + v
        elif op in _HEATER_OFF and 'S0' in (w.upper() for w in words[1:]):
            heater = _HEATER_OFF[op]
            if all(s['heater'] != heater for s in steps):
                steps.append({'heater': heater, 'z': z})
        if steps:
            steps[-1]['z'] = z  # where the plate is at the latest, until the next heater goes off
    return [{'heater': s['heater'], 'z': round(s['z'], 3)} for s in steps if s['z'] is not None]


# ---- the heat map: when each layer starts

# A job as sliced, in minutes from its start: `first` is the time the printer says is left as it begins (what its
# countdown runs down from), and `starts[i]` when layer i + 1 starts, with the job's end as the last entry -- so layer
# n runs from starts[n - 1] to starts[n], and whatever comes before starts[0] is the printer getting ready.
Plan = collections.namedtuple('Plan', 'first starts')

_M73 = re.compile(rb'^M73 (?:P\d+ R(\d+)|L(\d+))', re.M)
LAST_MINUTE = 0.5       # once the countdown reads 0 the job is taken to end this long after
HEAT_MIN_RATIO = 4.0    # the heat map spans at least this ratio of layer times, so an even job reads as one colour


def plan(gcode):
    """Sliced g-code (bytes) -> its Plan, or None when it carries no countdown (`M73 P.. R<minutes left>`) or no
    layer changes (`M73 L<n>`). The countdown is in whole minutes, so within each minute a layer change is placed by
    how far through that minute's g-code it comes."""
    marks, layers, last = [], [], None  # marks: (offset, minutes left) where the countdown changes
    for match in _M73.finditer(gcode):
        if match.group(1) is not None:
            left = int(match.group(1))
            if left != last:
                marks.append((match.start(), float(left)))
                last = left
        else:
            layers.append(match.start())
    if len(marks) < 2 or not layers:
        return None
    first = marks[0][1]
    if marks[-1][1] == 0 and marks[-1][0] < len(gcode):
        marks.append((len(gcode), -LAST_MINUTE))
    offsets = [offset for offset, _ in marks]

    def at(offset):
        i = max(0, min(bisect.bisect_right(offsets, offset) - 1, len(marks) - 2))
        (o0, r0), (o1, r1) = marks[i], marks[i + 1]
        through = min(1.0, max(0.0, (offset - o0) / (o1 - o0))) if o1 > o0 else 0.0
        return first - (r0 + (r1 - r0) * through)

    starts, latest = [], 0.0
    for offset in layers + [len(gcode)]:
        latest = max(latest, at(offset))  # never backwards
        starts.append(round(latest, 3))
    return Plan(first, tuple(starts)) if starts[-1] > 0 else None


def slowness(p):
    """How slow each of the plan's layers is beside the job's others: 0 (a quick one) .. 1 (a slow one), one figure
    per layer. The scale is the job's own: from its quick layers (10th percentile) to its slow ones (95th), by ratio."""
    durations = [b - a for a, b in zip(p.starts, p.starts[1:])]
    ranked = sorted(d for d in durations if d > 0) or [1.0]
    quick = ranked[len(ranked) // 10]
    slow = ranked[min(len(ranked) - 1, int(len(ranked) * 0.95))]
    span = math.log(max(slow / quick, HEAT_MIN_RATIO))
    return tuple(min(1.0, max(0.0, math.log(max(d, 1e-6) / quick) / span)) for d in durations)


def plan_answer(p, use=None):
    """A Plan as GET /printer/plan sends it, or None; with `use` (filament_use's answer, when it has a figure for each
    of the plan's starts) as "filament"."""
    if p is None:
        return None
    answer = {'first': p.first, 'starts': list(p.starts), 'slowness': [round(s, 3) for s in slowness(p)]}
    if use and all(len(u['grams']) == len(p.starts) for u in use):
        answer['filament'] = use
    return answer


# ---- the spools: how much of each filament the job uses, layer by layer

_TOTAL_GRAMS = re.compile(rb'^; total filament weight \[g\] : ([\d.,]+)', re.M)
_FLUSH = re.compile(rb' L([\d.]+)')
_TOOL = re.compile(rb'T(\d+)$')
_E = re.compile(rb' E(-?[\d.]+)')
GRAMS_PER_MM = 1.24 * math.pi * 0.0875 ** 2 / 10  # PLA's 1.24 g/cm³ through a 1.75 mm filament: a fallback only


def filament_use(gcode):
    """Sliced g-code (bytes) -> how much of each filament the job has used by each layer's start, or None when it
    extrudes nothing: [{"filament": its index (the g-code's T<n>, the printer's `mapping` index), "grams": [by the
    start of layer 1, of layer 2, ..., by the end]}], one figure for each of plan()'s starts (a layer starts at its
    `M73 L<n>`), for each filament the job uses.

    Every extrusion counts, as the tool it is made with: retractions take back what they push out. An H2S flushes
    the old filament out with the new one in its firmware (`M620.10 ... L<mm>`, before the `T<n>` that loads it), so
    the flush is the new filament's too. Studio's own total for each filament (`; total filament weight [g]`) is
    the truth: each filament's millimetres are scaled to it, so the forecast's last figure is the slicer's."""
    used, marks = {}, []  # used: tool -> mm so far; marks: a copy of `used` at each layer's start
    tool, relative, e, flush = 0, True, 0.0, 0.0  # Bambu firmware extrudes relative (M83) unless told M82
    for line in gcode.splitlines():
        if not line or line[0] == 59:  # ';'
            continue
        code = line.split(b';', 1)[0].rstrip()
        if code.startswith(b'G1 ') or code.startswith(b'G0 ') or code.startswith(b'G2 ') or code.startswith(b'G3 '):
            m = _E.search(code)
            if m:
                v = float(m.group(1))
                step = v if relative else v - e
                e = e + v if relative else v
                used[tool] = used.get(tool, 0.0) + step
        elif code.startswith(b'M73 L'):
            marks.append(dict(used))
        elif code == b'M83':
            relative = True
        elif code == b'M82':
            relative = False
        elif code.startswith(b'G92'):
            m = _E.search(code)
            if m:
                e = float(m.group(1))
        elif code.startswith(b'M620.10 ') and not flush:
            m = _FLUSH.search(code)
            if m:
                flush = float(m.group(1))
        elif code[:1] == b'T':
            m = _TOOL.match(code)
            if m and int(m.group(1)) < 64:  # T1000 (the laser's), T65535 (unload at the end) are no filament
                tool = int(m.group(1))
                used[tool] = used.get(tool, 0.0) + flush
                flush = 0.0
    marks.append(dict(used))
    totals = _TOTAL_GRAMS.search(gcode)
    grams = [float(g) for g in totals.group(1).split(b',') if g] if totals else []
    out = []
    for t in sorted(used):
        mm = used[t]
        if mm <= 0:
            continue
        per = grams[t] / mm if t < len(grams) and grams[t] > 0 else GRAMS_PER_MM
        out.append({'filament': t, 'grams': [round(max(0.0, m.get(t, 0.0)) * per, 2) for m in marks]})
    return out or None


# ---- the slicer settings

CONFIG_KEYS = ('print_settings_id', 'layer_height', 'wall_loops', 'sparse_infill_density',
               'sparse_infill_pattern', 'enable_support', 'support_type')
_CONFIG_LINE = re.compile(rb'^; (' + b'|'.join(k.encode() for k in CONFIG_KEYS) + rb') = (.*?)\r?$', re.M)
_TOTAL_LAYERS = re.compile(rb'^; total layer number: (\d+)', re.M)


def config(gcode):
    """Sliced g-code (bytes) -> {key: text} of the CONFIG_KEYS its CONFIG block sets (Studio writes the block near
    the top of the file)."""
    start = gcode.find(b'; CONFIG_BLOCK_START')
    end = gcode.find(b'; CONFIG_BLOCK_END', start)
    if start < 0 or end < 0:
        return {}
    return {m.group(1).decode(): m.group(2).decode('utf-8', 'replace').strip()
            for m in _CONFIG_LINE.finditer(gcode, start, end)}


def total_layers(gcode):
    """The layer count Studio writes in the g-code's header (`; total layer number: N`), else its `M73 L` marks."""
    match = _TOTAL_LAYERS.search(gcode, 0, 1 << 16)
    if match:
        return int(match.group(1))
    marks = {m.group(2) for m in _M73.finditer(gcode) if m.group(2) is not None}
    return len(marks) or None


def slice_info(xml):
    """Metadata/slice_info.config (bytes) -> its plate's metadata, {key: text}: "weight" in grams, "support_used"..."""
    plate = ET.fromstring(xml).find('plate')
    return {} if plate is None else {m.get('key'): m.get('value') for m in plate.findall('metadata') if m.get('key')}


def _number(text):
    try:
        value = float(str(text).rstrip('%'))
    except ValueError:
        return None
    return int(value) if value == int(value) else value


def support(cfg, info):
    """Studio's support type ("tree(auto)", "normal(manual)"...) when the slice has supports, "none" when it has
    none, None when the file does not say. The slice's own word comes first -- supports turned on with nothing to
    hold up print none -- else the setting."""
    if 'support_used' in info:
        supported = info['support_used'] == 'true'
    elif 'enable_support' in cfg:
        supported = cfg['enable_support'] == '1'
    else:
        return None
    return (cfg.get('support_type') or 'on') if supported else 'none'


def settings(cfg, info):
    """The key settings as GET /printer/plan sends them: {"preset", "edited", "objects", "layer" mm, "walls",
    "infill" %, "pattern", "support" (None when the slice has none), "weight" g}, any of them None when the file does
    not say. The sent file cannot tell whether the preset carried unsaved edits, or which settings objects override,
    so "edited" is None and "objects" {}."""
    supports = support(cfg, info)
    return {
        'preset': cfg.get('print_settings_id', '').strip('"') or None,
        'edited': None,
        'objects': {},
        'layer': _number(cfg.get('layer_height', '')),
        'walls': _number(cfg.get('wall_loops', '')),
        'infill': _number(cfg.get('sparse_infill_density', '')),
        'pattern': cfg.get('sparse_infill_pattern') or None,
        'support': None if supports in ('none', None) else supports,
        'weight': _number(info.get('weight', '')),
    }


# ---- the sent file

Sent = collections.namedtuple('Sent', 'gcode info')


def read_sent(path):
    """A sent .3mf -> Sent(its plate's g-code (bytes), its slice_info metadata {key: text}).
    Raises ValueError when the file is not a sliced 3MF."""
    try:
        with zipfile.ZipFile(path) as z:
            names = z.namelist()
            name = next((n for n in names if n.startswith('Metadata/') and n.endswith('.gcode')), None)
            if name is None:
                raise ValueError('no sliced g-code in it (slice the plate before sending it)')
            info = z.read('Metadata/slice_info.config') if 'Metadata/slice_info.config' in names else None
            return Sent(z.read(name), slice_info(info) if info else {})
    except (zipfile.BadZipFile, ET.ParseError, KeyError) as err:
        raise ValueError(f'not a sliced 3MF: {err}') from None
