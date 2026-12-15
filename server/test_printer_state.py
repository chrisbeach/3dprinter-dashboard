"""python3 -B -m unittest -q test_printer_state.py: a real idle H2S report (fixture_idle.json) and what a print adds."""
import copy
import json
import os
import unittest

from printer_state import merge, num, unpack, view, hms_code, fault_key, fault_pause, fault_text, TRAY_EXTERNAL
from update_hms import trim

HERE = os.path.dirname(os.path.abspath(__file__))
with open(os.path.join(HERE, 'fixture_idle.json')) as f:
    IDLE = json.load(f)


def printing():
    """The idle report with a print running on it: the fields a job changes."""
    r = copy.deepcopy(IDLE)
    merge(r, {'print': {
        'gcode_state': 'RUNNING', 'subtask_name': 'co2_case_v3', 'print_type': 'cloud', 'mc_percent': 42, 'mc_remaining_time': 95,
        'layer_num': 120, 'total_layer_num': 286, 'stg_cur': 0, 'spd_lvl': 2,
        'nozzle_temper': 249.5, 'nozzle_target_temper': 250.0, 'bed_temper': 80.0, 'bed_target_temper': 80.0,
        'device': {'ctc': {'info': {'temp': (55 << 16) | 48}},
                   'airduct': {'parts': [{'id': 16, 'state': 80}, {'id': 32, 'state': 30}, {'id': 48, 'state': 0}, {'id': 96, 'state': 100}]}},
        'ams': {'tray_now': '1', 'ams': [{'id': '0', 'humidity': '4', 'humidity_raw': '18', 'temp': '31.5', 'dry_time': 0, 'tray': [
            {'id': '0', 'tray_type': 'PLA', 'tray_sub_brands': 'PLA Matte', 'tray_color': 'FFFFFFFF', 'remain': 80, 'remain_g': 803},
            {'id': '1', 'tray_type': 'PETG', 'tray_sub_brands': 'PETG Basic', 'tray_color': '101820FF', 'remain': -1, 'remain_g': 0},
            {'id': '2', 'state': 0}, {'id': '3', 'state': 0}]}]},
        'mapping': [1, 65535],
        'hms': [{'attr': 0x03001200, 'code': 0x00020001}], 'print_error': 0,
    }})
    return r


class Merge(unittest.TestCase):
    def test_dicts_deeply_lists_and_scalars_replaced(self):
        r = {'print': {'a': 1, 'd': {'x': 1, 'y': 2}, 'l': [1, 2]}}
        merge(r, {'print': {'a': 2, 'd': {'y': 3}, 'l': [9]}})
        self.assertEqual(r, {'print': {'a': 2, 'd': {'x': 1, 'y': 3}, 'l': [9]}})


class Numbers(unittest.TestCase):
    def test_num_reads_the_firmwares_mixed_types(self):
        self.assertEqual(num('44'), 44)
        self.assertEqual(num('-38dBm'), -38)
        self.assertEqual(num(30.2), 30.2)
        self.assertIsNone(num(None))
        self.assertIsNone(num(''))
        self.assertIsNone(num(True))

    def test_unpack_splits_reading_and_target(self):
        self.assertEqual(unpack(36), (36, 0))
        self.assertEqual(unpack((65 << 16) | 48), (48, 65))
        self.assertEqual(unpack(None), (None, None))

    def test_hms_code_spelling(self):
        self.assertEqual(hms_code(0x03001200, 0x00020001), '0300-1200-0002-0001')


class IdleReport(unittest.TestCase):
    def setUp(self):
        self.v = view(IDLE, 1000.0)

    def test_not_printing_after_a_finished_calibration(self):
        self.assertFalse(self.v['printing'])
        self.assertEqual(self.v['job']['state'], 'FINISH')
        self.assertTrue(self.v['job']['system'])
        self.assertEqual(self.v['job']['name'], 'auto_cali_for_user_param.gcode')
        self.assertEqual(self.v['job']['percent'], 100)
        self.assertIsNone(self.v['job']['layers'], 'a job without layers has no layer count')

    def test_temperatures(self):
        self.assertEqual(self.v['temps']['nozzle'], {'now': 38.0, 'target': 0.0})
        self.assertEqual(self.v['temps']['bed'], {'now': 47.0, 'target': 0.0})
        self.assertEqual(self.v['temps']['chamber'], {'now': 36, 'target': 0})

    def test_fans_from_the_air_duct(self):
        self.assertEqual(self.v['fans'], {'part': 0, 'aux': 0, 'chamber': 0})

    def test_an_empty_ams_and_no_external_spool(self):
        ams = self.v['ams']
        self.assertIsNone(ams['active'])
        self.assertEqual(len(ams['units']), 1)
        self.assertEqual(ams['units'][0]['humidity'], 44)
        self.assertEqual(ams['units'][0]['temp'], 30.2)
        self.assertEqual([t['empty'] for t in ams['units'][0]['trays']], [True] * 4)
        self.assertEqual(ams['external'], {'slot': TRAY_EXTERNAL, 'empty': True})

    def test_the_rest(self):
        self.assertEqual(self.v['wifi'], -38)
        self.assertEqual(self.v['nozzle'], {'diameter': 0.4, 'type': 'HS01'})
        self.assertEqual(self.v['faults'], [])
        self.assertEqual(self.v['at'], 1000.0)


def paused(**fields):
    """The printing report with the job paused, and whatever else the pause changed."""
    r = printing()
    merge(r, {'print': {'gcode_state': 'PAUSE', 'hms': [], 'print_error': 0, **fields}})
    return r


class FaultPause(unittest.TestCase):
    # an H2S stopped by its AI monitoring over purged filament piled up in the chute
    PILE_UP = {'stg_cur': 0, 'print_error': 50364426, 'hms': [{'attr': 201327360, 'code': 196614}]}

    def test_the_real_pile_up_pause(self):
        v = view(paused(**self.PILE_UP), 0)
        self.assertEqual(v['faults'], ['0C00-0300-0003-0006', '0300-800A'])
        self.assertTrue(v['job']['fault_pause'])
        self.assertTrue(v['printing'], 'the job still owns the printer')

    def test_a_pause_by_hand_is_not_one_even_under_a_standing_notice(self):
        drying = [{'attr': 0x07002500, 'code': 0x00020001}]  # "AMS A uses printer power for drying": there all print long
        self.assertFalse(view(paused(stg_cur=16, hms=drying), 0)['job']['fault_pause'])
        self.assertFalse(view(paused(stg_cur=0, hms=drying), 0)['job']['fault_pause'])

    def test_a_pause_written_into_the_gcode_is_not_one(self):
        for stage in (5, 30):
            self.assertFalse(view(paused(stg_cur=stage), 0)['job']['fault_pause'], stage)

    def test_the_firmwares_fault_pause_stages_count_without_a_print_error(self):
        for stage in (6, 17, 20, 21, 23, 26, 27, 28, 32, 33, 34, 35):
            self.assertTrue(view(paused(stg_cur=stage), 0)['job']['fault_pause'], stage)

    def test_only_while_paused(self):
        for state in ('RUNNING', 'PREPARE', 'FAILED', 'FINISH', 'IDLE'):
            r = paused(**self.PILE_UP)
            r['print']['gcode_state'] = state
            self.assertFalse(view(r, 0)['job']['fault_pause'], state)

    def test_the_firmwares_mixed_types_and_a_bare_report(self):
        self.assertTrue(fault_pause({'gcode_state': 'PAUSE', 'print_error': '50364426'}))
        self.assertTrue(fault_pause({'gcode_state': 'PAUSE', 'stg_cur': '6'}))
        self.assertFalse(fault_pause({'gcode_state': 'PAUSE'}))
        self.assertFalse(fault_pause({}))
        self.assertFalse(view(IDLE, 0)['job']['fault_pause'])


class PrintingReport(unittest.TestCase):
    def setUp(self):
        self.v = view(printing(), 2000.0)

    def test_printing(self):
        self.assertTrue(self.v['printing'])
        self.assertEqual(self.v['job'], {'state': 'RUNNING', 'name': 'co2_case_v3', 'system': False, 'percent': 42, 'layer': 120,
                                         'layers': 286, 'remaining': 95, 'stage': 0, 'speed': 2, 'fault_pause': False})

    def test_every_job_state_that_owns_the_printer_counts(self):
        for state, want in (('PREPARE', True), ('SLICING', True), ('PAUSE', True), ('FAILED', False), ('IDLE', False), ('FINISH', False)):
            r = printing()
            r['print']['gcode_state'] = state
            self.assertEqual(view(r, 0)['printing'], want, state)

    def test_chamber_target_unpacked_and_fans_by_duct_part(self):
        self.assertEqual(self.v['temps']['chamber'], {'now': 48, 'target': 55})
        self.assertEqual(self.v['fans'], {'part': 80, 'aux': 30, 'chamber': 0})

    def test_fans_fall_back_to_the_gear_fields(self):
        r = printing()
        del r['print']['device']['airduct']
        r['print'].update(cooling_fan_speed='15', big_fan1_speed='6', big_fan2_speed='0')
        self.assertEqual(view(r, 0)['fans'], {'part': 100, 'aux': 40, 'chamber': 0})

    def test_trays(self):
        ams = self.v['ams']
        self.assertEqual(ams['active'], 1)
        trays = ams['units'][0]['trays']
        self.assertEqual(trays[0], {'slot': 0, 'empty': False, 'material': 'PLA', 'name': 'PLA Matte', 'colour': '#ffffff', 'remain': 80,
                                    'grams': 803})
        self.assertEqual(trays[1]['remain'], None, 'a spool without a tag has no remaining figure')
        self.assertEqual(trays[1]['grams'], None, '...in grams either: its remain_g 0 is no reading')
        self.assertEqual(ams['mapping'], [1, None], "the job's T0 feeds from slot 2; 65535 maps to no slot")
        self.assertEqual(trays[1]['colour'], '#101820')
        self.assertTrue(trays[2]['empty'])
        self.assertEqual(ams['units'][0]['humidity'], 18)

    def test_grams_left_take_the_lower_of_the_ams_s_two_estimates(self):
        r = printing()
        r['print']['ams']['ams'][0]['tray'][0].update(remain=43, remain_g=433, tray_weight='500')  # as a 500 g spool read
        self.assertEqual(view(r, 0)['ams']['units'][0]['trays'][0]['grams'], 215)
        r['print']['ams']['ams'][0]['tray'][0].update(remain=62, remain_g=629, tray_weight='1000')
        self.assertEqual(view(r, 0)['ams']['units'][0]['trays'][0]['grams'], 620)

    def test_an_ams_ht_s_slot_is_numbered_as_the_unit(self):
        r = printing()
        r['print']['ams']['ams'].append({'id': '128', 'humidity_raw': '10', 'temp': '30', 'tray': [
            {'id': '0', 'tray_type': 'PETG', 'tray_color': '000000FF', 'remain': 50, 'remain_g': 500}]})
        r['print']['mapping'] = [128]
        ams = view(r, 0)['ams']
        self.assertEqual(ams['units'][1]['trays'][0]['slot'], 128)
        self.assertEqual(ams['mapping'], [128])

    def test_faults(self):
        self.assertEqual(self.v['faults'], ['0300-1200-0002-0001'])
        r = printing()
        r['print']['print_error'] = 0x05008051
        self.assertEqual(view(r, 0)['faults'], ['0300-1200-0002-0001', '0500-8051'])

    def test_fault_text_from_bambus_list(self):
        texts = {'hms': {'0300120000020001': 'Heatbed hot.'}, 'error': {'05008051': 'Build plate mismatch.'}}
        r = printing()
        r['print']['print_error'] = 0x05008051
        self.assertEqual(view(r, 0, texts)['fault_text'], {'0300-1200-0002-0001': 'Heatbed hot.', '0500-8051': 'Build plate mismatch.'})
        self.assertEqual(view(r, 0)['fault_text'], {}, 'no list: codes only')
        self.assertEqual(fault_text(['0700-2000-0002-0001'], texts), {}, 'a code the list does not know is left out')

    def test_fault_key_as_bambu_studio_looks_it_up(self):
        self.assertEqual(fault_key('0700-2501-0002-0001'), '0700250000020001', "the attr's low byte is not part of the code")
        self.assertEqual(fault_key('0500-8051'), '05008051')


class FaultList(unittest.TestCase):
    def test_trim_keeps_described_codes_one_line_each(self):
        data = {'ver': 7, 'data': {'device_hms': {'en': [{'ecode': '0700250000020001', 'intro': 'AMS A uses\nprinter  power.'},
                                                         {'ecode': '0300960000030001', 'intro': ''}]},
                                   'device_error': {'en': [{'ecode': '05008051', 'intro': 'Build plate mismatch.'}]}}}
        self.assertEqual(trim(data, '093'), {'model': '093', 'ver': 7, 'hms': {'0700250000020001': 'AMS A uses printer power.'},
                                             'error': {'05008051': 'Build plate mismatch.'}})

    @unittest.skipUnless(os.path.exists(os.path.join(HERE, 'hms_en.json')), 'no local hms_en.json (update_hms.py writes it)')
    def test_a_local_list_reads_and_knows_the_h2s(self):
        with open(os.path.join(HERE, 'hms_en.json')) as f:
            data = json.load(f)
        self.assertEqual(data['model'], '093', "the H2S's serial prefix")
        self.assertIn('Front door open', data['hms']['0300960000030001'])


class EmptyReport(unittest.TestCase):
    def test_nothing_heard_yet(self):
        v = view({}, None)
        self.assertFalse(v['printing'])
        self.assertEqual(v['job']['state'], 'UNKNOWN')
        self.assertEqual(v['ams']['units'], [])


if __name__ == '__main__':
    unittest.main()
