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
