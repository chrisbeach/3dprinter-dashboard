"""python3 -B -m unittest -q test_gcode.py"""
import os
import tempfile
import unittest

import gcode
from fake_sliced import gcode as fake_gcode, sliced_3mf


class Walls(unittest.TestCase):
    def test_the_box_s_outer_walls(self):
        w = gcode.walls(fake_gcode(layers=5))
        self.assertEqual(w['layers'], [0.2, 0.4, 0.6, 0.8, 1.0])
        self.assertEqual(w['bounds'], [100.0, 100.0, 0.0, 120.0, 120.0, 1.0])
        self.assertEqual(w['quantum'], 100)
        loop = w['bands'][0]['loops'][0]
        self.assertEqual(loop[:4], [10000, 10000, 12000, 10000])  # the infill is not a wall
        self.assertEqual(w['bands'][-1]['z1'], 1.0)

    def test_finish_follows_the_plate_down_as_the_heaters_go_off(self):
        end = '\n'.join([
            '; Z_HEIGHT: 42', 'G1 X10 Y10 E1', '; MACHINE_END_GCODE_START', 'G90', 'G1 Z42.4 F900', 'G1 Z52 F900 ; lower z',
            'M140 S0 ; turn off bed', 'G150.2', 'M104 S0; turn off hotend', 'M400', 'G1 Z121 F600', 'G1 Z119', 'M400 S180'])
        self.assertEqual(gcode.finish(end), [{'heater': 'bed', 'z': 52.0}, {'heater': 'nozzle', 'z': 119.0}])
        # relative moves, a heater turned off twice (the first time counts), nothing moving after the last (still there)
        rel = '\n'.join(['; Z_HEIGHT: 10', 'M104 S0', 'G91', 'G1 Z5', 'M104 S0', 'G1 Z5', 'M140 S0'])
        self.assertEqual(gcode.finish(rel), [{'heater': 'nozzle', 'z': 20.0}, {'heater': 'bed', 'z': 20.0}])
        self.assertEqual(gcode.finish('; Z_HEIGHT: 10\nM104 S200\nM140 S60\nG1 Z20'), [])  # set, not off
        self.assertEqual(gcode.finish('G1 Z5\nM140 S0'), [])  # no layers
        self.assertIn('finish', gcode.walls(fake_gcode()))

    def test_finish_of_a_real_h2s_end(self):
        """The H2S's end g-code (Studio, 2026-03) as E081, a 42 mm coupon, was sent: 10 mm down and the bed off, then
        the nozzle off and down by about half the job's height again, where it stays for the air purification."""
        h2s = '\n'.join(['; Z_HEIGHT: 42', '; MACHINE_END_GCODE_START', 'G392 S0', 'M400', 'G92 E0', 'M211 Z1', 'G90',
            'G1 Z42.4 F900 ; lower z a little', 'M1002 judge_flag timelapse_record_flag', 'M622 J1', '    G150.3', 'M623',
            'G90', 'G1 Z52 F900 ; lower z a little', 'M141 S0 ; turn off chamber heating', 'M140 S0 ; turn off bed',
            'M106 S0 ; turn off fan', 'M620 S65535', 'T65535', 'G150.2', 'M621 S65535', 'G150.3', 'M104 S0; turn off hotend',
            'M400 ; wait all motion done', 'M17 S', 'M17 Z0.4', '        G1 Z121 F600', '        G1 Z119', 'M400 P100',
            'M17 R', 'M400 S180', 'M73 P100 R0'])
        self.assertEqual(gcode.finish(h2s), [{'heater': 'bed', 'z': 52.0}, {'heater': 'nozzle', 'z': 119.0}])

    def test_no_outer_walls_is_none(self):
        self.assertIsNone(gcode.walls(b'G1 X1 Y1 E1\n'))

    def test_an_arc_becomes_chords(self):
        text = '; Z_HEIGHT: 0.2\n; FEATURE: Outer wall\nG0 X10 Y0\nG3 X-10 Y0 I-10 J0 E1\n'
        loop = gcode.parse_layers(text)[0].loops[0]
        self.assertGreater(len(loop), 10)
        self.assertTrue(all(abs((px ** 2 + py ** 2) ** 0.5 - 10) < 1e-6 for px, py in loop))
        self.assertTrue(all(py >= -1e-9 for _, py in loop))  # counter-clockwise from +x: over the top

    def test_simplify_keeps_corners_drops_the_straight(self):
        line = [(0, 0), (1, 0), (2, 0), (2, 1), (2, 2)]
        self.assertEqual(gcode.simplify(line, 0.01), [(0, 0), (2, 0), (2, 2)])


class Plan(unittest.TestCase):
    def test_layers_start_along_the_countdown(self):
        p = gcode.plan(fake_gcode(layers=5, minutes=10))
        self.assertEqual(p.first, 10.0)
        self.assertEqual(len(p.starts), 6)  # each layer's start, then the end
        self.assertEqual(list(p.starts), sorted(p.starts))
        self.assertGreater(p.starts[-1], p.starts[0])

    def test_without_a_countdown_there_is_no_plan(self):
        self.assertIsNone(gcode.plan(b'M73 L1\nG1 X1\n'))

    def test_the_answer_has_a_slowness_per_layer(self):
        answer = gcode.plan_answer(gcode.plan(fake_gcode(layers=5)))
        self.assertEqual(len(answer['slowness']), 5)
        self.assertTrue(all(0 <= s <= 1 for s in answer['slowness']))
        self.assertIsNone(gcode.plan_answer(None))


class Settings(unittest.TestCase):
    def test_from_the_config_block_and_slice_info(self):
        sent_gcode = fake_gcode(preset='0.16mm Fine')
        s = gcode.settings(gcode.config(sent_gcode), {'weight': '12.5', 'support_used': 'false'})
        self.assertEqual(s, {'preset': '0.16mm Fine', 'edited': None, 'objects': {}, 'layer': 0.2, 'walls': 2,
                             'infill': 15, 'pattern': 'gyroid', 'support': None, 'weight': 12.5})

    def test_supports_used_name_their_type(self):
        cfg = {'enable_support': '1', 'support_type': 'tree(auto)'}
        self.assertEqual(gcode.settings(cfg, {'support_used': 'true'})['support'], 'tree(auto)')
        self.assertIsNone(gcode.settings(cfg, {'support_used': 'false'})['support'])  # turned on, nothing to hold up

    def test_the_layer_count(self):
        self.assertEqual(gcode.total_layers(fake_gcode(layers=7)), 7)
        self.assertEqual(gcode.total_layers(b'M73 L1\nM73 L2\nM73 L2\n'), 2)


class ReadSent(unittest.TestCase):
    def test_a_sliced_3mf(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, 'a.3mf')
            with open(path, 'wb') as f:
                f.write(sliced_3mf(layers=4, weight='9'))
            sent = gcode.read_sent(path)
            self.assertEqual(gcode.total_layers(sent.gcode), 4)
            self.assertEqual(sent.info['weight'], '9')

    def test_not_a_3mf_or_not_sliced(self):
        with tempfile.TemporaryDirectory() as tmp:
            junk = os.path.join(tmp, 'junk.3mf')
            with open(junk, 'wb') as f:
                f.write(b'not a zip')
            with self.assertRaises(ValueError):
                gcode.read_sent(junk)
            import zipfile
            unsliced = os.path.join(tmp, 'model.3mf')
            with zipfile.ZipFile(unsliced, 'w') as z:
                z.writestr('3D/3dmodel.model', '<model/>')
            with self.assertRaises(ValueError):
                gcode.read_sent(unsliced)


if __name__ == '__main__':
    unittest.main()
