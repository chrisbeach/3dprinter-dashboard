"""python3 -B -m unittest -q test_printer_config.py"""
import os
import tempfile
import unittest

from printer_config import Config, ConfigError, load_env_file, parse_env_file
from update_hms import pick_model


class EnvFile(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.path = os.path.join(self.dir.name, '.env')

    def tearDown(self):
        self.dir.cleanup()

    def write(self, text):
        with open(self.path, 'w') as f:
            f.write(text)

    def test_parse_skips_comments_and_strips_export_and_quotes(self):
        text = '# comment\n\nPRINTER_HOST=10.0.0.5\nexport PRINTER_NAME="Garage H2S"\nPRINTER_PLAN_URL=\'http://x/plan?a=b\'\nEMPTY=\n'
        self.assertEqual(parse_env_file(text), {'PRINTER_HOST': '10.0.0.5', 'PRINTER_NAME': 'Garage H2S',
                                                'PRINTER_PLAN_URL': 'http://x/plan?a=b', 'EMPTY': ''})

    def test_parse_rejects_a_line_without_equals(self):
        with self.assertRaises(ConfigError):
            parse_env_file('PRINTER_HOST\n')

    def test_the_environment_wins_over_the_file(self):
        self.write('PRINTER_HOST=from-file\nPRINTER_NAME=file name\n')
        env = {'PRINTER_HOST': 'from-env', 'PRINTER_ENV_FILE': self.path}
        self.assertEqual(load_env_file(env), self.path)
        self.assertEqual(env['PRINTER_HOST'], 'from-env')
        self.assertEqual(env['PRINTER_NAME'], 'file name')

    def test_an_explicit_path_argument(self):
        self.write('PRINTER_SERIAL=ABC\n')
        env = {}
        load_env_file(env, self.path)
        self.assertEqual(env, {'PRINTER_SERIAL': 'ABC'})

    def test_a_missing_named_file_is_an_error(self):
        with self.assertRaises(ConfigError):
            load_env_file({'PRINTER_ENV_FILE': os.path.join(self.dir.name, 'nope')})


class Settings(unittest.TestCase):
    def test_client_config_all_unset(self):
        self.assertEqual(Config({}).client_config(), {'name': None, 'plan': 'printer/plan', 'toolpath': 'printer/toolpath', 'power': None})

    def test_power_needs_both_prometheus_and_query(self):
        self.assertIsNone(Config({'PRINTER_POWER_PROMETHEUS': 'http://prom:9090'}).power)
        self.assertIsNone(Config({'PRINTER_POWER_QUERY': 'watts'}).power)
        self.assertIsNone(Config({'PRINTER_POWER_PROMETHEUS': 'http://prom:9090', 'PRINTER_POWER_QUERY': ' '}).power)
        self.assertEqual(Config({'PRINTER_POWER_PROMETHEUS': 'http://prom:9090', 'PRINTER_POWER_QUERY': 'watts'}).power,
                         {'prometheus': 'http://prom:9090', 'query': 'watts', 'ageQuery': None, 'label': None, 'unit': None})

    def test_client_config_all_set(self):
        env = {'PRINTER_NAME': 'H2S', 'PRINTER_PLAN_URL': 'http://h:1/plan', 'PRINTER_TOOLPATH_URL': 'http://h:1/toolpath',
               'PRINTER_POWER_PROMETHEUS': 'http://prom:9090', 'PRINTER_POWER_QUERY': 'watts', 'PRINTER_POWER_AGE_QUERY': 'age',
               'PRINTER_POWER_LABEL': 'POWER', 'PRINTER_POWER_UNIT': 'W'}
        self.assertEqual(Config(env).client_config(), {
            'name': 'H2S', 'plan': 'http://h:1/plan', 'toolpath': 'http://h:1/toolpath',
            'power': {'prometheus': 'http://prom:9090', 'query': 'watts', 'ageQuery': 'age', 'label': 'POWER', 'unit': 'W'}})

    def test_printer_host_is_required(self):
        with self.assertRaisesRegex(ConfigError, 'PRINTER_HOST'):
            Config({'PRINTER_ACCESS_CODE': 'x'}).check_printer()

    def test_access_code_from_the_environment_or_the_file(self):
        Config({'PRINTER_HOST': 'h', 'PRINTER_ACCESS_CODE': 'x'}).check_printer()
        with tempfile.NamedTemporaryFile('w', suffix='.code') as f:
            f.write(' 1234abcd\n')
            f.flush()
            self.assertEqual(Config({'PRINTER_CODE_FILE': f.name}).access_code(), '1234abcd')
            self.assertEqual(Config({'PRINTER_CODE_FILE': f.name, 'PRINTER_ACCESS_CODE': 'env'}).access_code(), 'env')
        with self.assertRaisesRegex(ConfigError, 'access code'):
            Config({'PRINTER_HOST': 'h', 'PRINTER_CODE_FILE': '/nonexistent/code'}).check_printer()

    def test_go2rtc_stream(self):
        self.assertEqual(Config({'PRINTER_HOST': '10.0.0.5', 'PRINTER_ACCESS_CODE': 'abc'}).go2rtc_streams(),
                         'streams:\n  printer: "rtspx://bblp:abc@10.0.0.5:322/streaming/live/1"\n')



class HmsModel(unittest.TestCase):
    def test_model_from_argument_serial_or_the_only_cached_one(self):
        with tempfile.TemporaryDirectory() as studio:
            self.assertEqual(pick_model(studio, model='094'), '094')
            self.assertEqual(pick_model(studio, serial='093XXXXXXXXXXXX'), '093')
            with self.assertRaises(SystemExit):
                pick_model(studio)
            os.makedirs(os.path.join(studio, 'hms', 'cloud'))
            open(os.path.join(studio, 'hms', 'cloud', 'hms_en_093.json'), 'w').close()
            self.assertEqual(pick_model(studio), '093')
            open(os.path.join(studio, 'hms', 'cloud', 'hms_en_01P.json'), 'w').close()
            with self.assertRaises(SystemExit):
                pick_model(studio)


if __name__ == '__main__':
    unittest.main()
