"""A small sliced .gcode.3mf for the tests: a 20 mm square box, `layers` layers of 0.2 mm, outer walls and a
slicer countdown, as Bambu Studio writes them."""
import io
import zipfile


def gcode(layers=5, minutes=10, x=100.0, y=100.0, size=20.0, preset='0.20mm Standard @BBL H2S'):
    lines = [f'; total layer number: {layers}', '; CONFIG_BLOCK_START', f'; print_settings_id = {preset}',
             '; layer_height = 0.2', '; wall_loops = 2', '; sparse_infill_density = 15%',
             '; sparse_infill_pattern = gyroid', '; enable_support = 0', '; support_type = tree(auto)',
             '; CONFIG_BLOCK_END', 'G90', f'M73 P0 R{minutes}']
    corners = [(x, y), (x + size, y), (x + size, y + size), (x, y + size), (x, y)]
    for n in range(1, layers + 1):
        z = round(0.2 * n, 3)
        lines += [f'M73 L{n}', f'; Z_HEIGHT: {z}', '; LAYER_HEIGHT: 0.2', f'G1 Z{z}', f'G0 X{x} Y{y}',
                  '; FEATURE: Outer wall']
        lines += [f'G1 X{cx} Y{cy} E0.5' for cx, cy in corners[1:]]
        lines += ['; FEATURE: Sparse infill', f'G1 X{x + 5} Y{y + 5} E0.2']
        lines.append(f'M73 P{int(100 * n / layers)} R{max(0, minutes - round(minutes * n / layers))}')
    return '\n'.join(lines + ['M73 P100 R0', '; end', '']).encode()


def sliced_3mf(layers=5, weight='12.5', **kw):
    """The 3MF's bytes."""
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, 'w') as z:
        z.writestr('Metadata/plate_1.gcode', gcode(layers, **kw))
        z.writestr('Metadata/slice_info.config', '<?xml version="1.0"?><config><plate>'
                   f'<metadata key="weight" value="{weight}"/><metadata key="support_used" value="false"/>'
                   '</plate></config>')
    return buf.getvalue()
