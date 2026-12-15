"""python3 -B -m unittest -q test_printer_server.py (needs aiohttp and aiomqtt: the server's venv)"""
import json
import logging
import os
import tempfile
import time
import unittest

import aiomqtt
from aiohttp.test_utils import TestClient, TestServer

import printer_server
from fake_sliced import sliced_3mf
from printer_config import Config
from printer_server import Hub, build_app, load_fault_texts, mqtt_session, serial_from_topic

logging.disable(logging.WARNING)


class AppTest(unittest.IsolatedAsyncioTestCase):
    """A server built from `env` (on top of a temporary web and data directory), no MQTT."""
    env = {}

    async def asyncSetUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.web = os.path.join(self.tmp.name, 'web')
        os.makedirs(self.web)
        with open(os.path.join(self.web, 'printer.html'), 'w') as f:
            f.write('<!doctype html><title>printer</title>')
        with open(os.path.join(self.web, 'printer.css'), 'w') as f:
            f.write('body {}')
        env = {'PRINTER_WEB_DIR': self.web, 'PRINTER_DATA_DIR': self.tmp.name,
               'PRINTER_FAULT_TEXTS': os.path.join(self.tmp.name, 'missing-hms.json'), **self.env}
        self.client = TestClient(TestServer(build_app(Config(env), background=False)))
        await self.client.start_server()

    async def asyncTearDown(self):
        await self.client.close()
        self.tmp.cleanup()


class ConfigJson(AppTest):
    async def test_all_unset_is_all_null(self):
        response = await self.client.get('/config.json')
        self.assertEqual(response.status, 200)
        self.assertEqual(response.headers['Cache-Control'], 'no-store')
        self.assertEqual(await response.json(), {'name': None, 'plan': 'printer/plan', 'toolpath': 'printer/toolpath', 'power': None})


class ConfigJsonSet(AppTest):
    env = {'PRINTER_NAME': 'H2S', 'PRINTER_PLAN_URL': 'http://h:1/plan', 'PRINTER_POWER_PROMETHEUS': 'http://prom:9090',
           'PRINTER_POWER_QUERY': 'watts', 'PRINTER_POWER_UNIT': 'W'}

    async def test_values_from_the_environment(self):
        response = await self.client.get('/config.json')
        self.assertEqual(await response.json(), {
            'name': 'H2S', 'plan': 'http://h:1/plan', 'toolpath': 'printer/toolpath',
            'power': {'prometheus': 'http://prom:9090', 'query': 'watts', 'ageQuery': None, 'label': None, 'unit': 'W'}})


class JobRoutes(AppTest):
    """PUT /printer/job, then the printer starts the job: its plan and toolpath from the file."""
    env = {'PRINTER_WRITE_TOKEN': 'secret'}
    auth = {'Authorization': 'Bearer secret'}

    def run_job(self, name, layers, state='RUNNING'):
        hub = self.client.app[printer_server.HUB]
        hub.mqtt = True
        hub.on_report({'print': {'gcode_state': state, 'subtask_name': name, 'total_layer_num': layers}}, time.time())

    async def test_an_upload_becomes_the_running_job_s(self):
        response = await self.client.put('/printer/job', data=sliced_3mf(layers=5), headers=self.auth)
        self.assertEqual(response.status, 200)
        self.assertEqual((await response.json())['layers'], 5)
        self.run_job('box', 5)
        toolpath = await (await self.client.get('/printer/toolpath?job=box&printing=1')).json()
        self.assertEqual(toolpath['job'], 'box')
        self.assertTrue(toolpath['printing'])
        self.assertEqual(toolpath['toolpath']['bounds'], [100.0, 100.0, 0.0, 120.0, 120.0, 1.0])
        plan = await (await self.client.get('/printer/plan?job=box&printing=1')).json()
        self.assertEqual(len(plan['plan']['starts']), 6)
        self.assertEqual(plan['settings']['walls'], 2)

    async def test_another_job_gets_nulls(self):
        await self.client.put('/printer/job', data=sliced_3mf(layers=5), headers=self.auth)
        self.run_job('box', 9)  # not the uploaded file's layer count
        self.assertIsNone((await (await self.client.get('/printer/toolpath?job=box')).json())['toolpath'])
        plan = await (await self.client.get('/printer/plan?job=other')).json()
        self.assertEqual((plan['plan'], plan['settings']), (None, None))

    async def test_a_finished_job_does_not_claim(self):
        await self.client.put('/printer/job', data=sliced_3mf(layers=5), headers=self.auth)
        self.run_job('old', 5, state='FINISH')
        self.assertIsNone((await (await self.client.get('/printer/toolpath?job=old')).json())['toolpath'])

    async def test_the_upload_needs_the_token(self):
        response = await self.client.put('/printer/job', data=sliced_3mf())
        self.assertEqual(response.status, 401)

    async def test_a_file_that_is_not_sliced_is_refused(self):
        response = await self.client.put('/printer/job', data=b'not a 3mf', headers=self.auth)
        self.assertEqual(response.status, 400)
        self.assertEqual(os.listdir(os.path.join(self.tmp.name, 'jobs')), [])

    async def test_too_large_is_refused(self):
        limit = printer_server.MAX_UPLOAD
        printer_server.MAX_UPLOAD = 1000
        try:
            response = await self.client.put('/printer/job', data=sliced_3mf(), headers=self.auth)
            self.assertEqual(response.status, 413)
        finally:
            printer_server.MAX_UPLOAD = limit


class Static(AppTest):
    async def test_root_is_printer_html(self):
        response = await self.client.get('/')
        self.assertEqual(response.status, 200)
        self.assertIn('<title>printer</title>', await response.text())
        self.assertTrue(response.headers['Content-Type'].startswith('text/html'))

    async def test_files_and_api_side_by_side(self):
        self.assertEqual(await (await self.client.get('/printer.css')).text(), 'body {}')
        self.assertEqual((await self.client.get('/missing.js')).status, 404)
        self.assertEqual((await self.client.get('/../server/printer_server.py')).status, 404)
        state = await self.client.get('/printer/state')
        self.assertEqual(state.status, 200)
        self.assertEqual(state.headers['Access-Control-Allow-Origin'], '*')
        self.assertFalse((await state.json())['online'])
        self.assertEqual((await self.client.get('/healthz')).status, 200)


class NoWebDir(unittest.IsolatedAsyncioTestCase):
    async def test_the_api_works_without_the_page(self):
        with tempfile.TemporaryDirectory() as tmp:
            config = Config({'PRINTER_WEB_DIR': os.path.join(tmp, 'none'), 'PRINTER_DATA_DIR': tmp})
            async with TestClient(TestServer(build_app(config, background=False))) as client:
                self.assertEqual((await client.get('/')).status, 404)
                self.assertEqual((await client.get('/printer/state')).status, 200)


class OpenWrites(AppTest):
    async def test_without_a_token_the_put_is_open(self):
        response = await self.client.put('/printer/alert', json={'text': 'check the plate'})
        self.assertEqual(await response.json(), {'alert': 'check the plate'})


class TokenWrites(AppTest):
    env = {'PRINTER_WRITE_TOKEN': 's3cret'}

    async def test_the_put_needs_the_token(self):
        for headers in ({}, {'Authorization': 'Bearer wrong'}, {'Authorization': 's3cret'}):
            self.assertEqual((await self.client.put('/printer/alert', json={'text': 'x'}, headers=headers)).status, 401, headers)
        ok = {'Authorization': 'Bearer s3cret'}
        self.assertEqual((await self.client.put('/printer/alert', json={'text': 'x'}, headers=ok)).status, 200)

    async def test_reads_stay_open(self):
        self.assertEqual((await self.client.get('/printer/state')).status, 200)


class FaultTexts(unittest.TestCase):
    def test_a_missing_file_means_codes_without_texts(self):
        self.assertEqual(load_fault_texts('/nonexistent/hms_en.json'), {})
        with tempfile.TemporaryDirectory() as tmp:
            hub = Hub(load_fault_texts(os.path.join(tmp, 'hms_en.json')))
            hub.mqtt = True
            hub.on_report({'print': {'gcode_state': 'PAUSE', 'print_error': 0x05008051}}, 100.0)
            state = hub.state(100.0)
        self.assertEqual(state['faults'], ['0500-8051'])
        self.assertEqual(state['fault_text'], {})


class History(unittest.TestCase):
    def test_temperatures_and_the_part_fan(self):
        hub = Hub()
        hub.mqtt = True
        hub.on_report({'print': {'nozzle_temper': 220.4, 'bed_temper': 60, 'cooling_fan_speed': '15'}}, 100.0)
        hub.sample(101.0)
        event = hub.history_event()
        self.assertEqual(event['series'], ['nozzle', 'bed', 'chamber', 'part'])
        self.assertEqual(event['samples'], [[101, 220.4, 60, None, 100]])

    def test_nothing_while_offline(self):
        hub = Hub()
        hub.sample(101.0)
        self.assertEqual(hub.history_event()['samples'], [])


class FakeClient:
    """Stands in for aiomqtt.Client: records subscriptions and publishes, replays `incoming`."""

    def __init__(self, incoming):
        self.incoming, self.subscribed, self.published = incoming, [], []

    async def subscribe(self, topic):
        self.subscribed.append(topic)

    async def publish(self, topic, payload):
        self.published.append((topic, json.loads(payload)))

    @property
    async def messages(self):
        for topic, payload in self.incoming:
            yield aiomqtt.Message(topic, json.dumps(payload).encode(), 0, False, 0, None)


PUSHALL = {'pushing': {'sequence_id': '0', 'command': 'pushall'}}


class SerialDiscovery(unittest.IsolatedAsyncioTestCase):
    def test_serial_from_topic(self):
        self.assertEqual(serial_from_topic('device/01P00A000000001/report'), '01P00A000000001')
        self.assertEqual(serial_from_topic(aiomqtt.Topic('device/ABC/report')), 'ABC')
        self.assertIsNone(serial_from_topic('device/ABC/request'))
        self.assertIsNone(serial_from_topic('device//report'))
        self.assertIsNone(serial_from_topic('other'))

    async def test_a_configured_serial_is_asked_at_once(self):
        hub = Hub({})
        client = FakeClient([('device/ABC/report', {'print': {'gcode_state': 'IDLE'}})])
        hub.serial = 'ABC'
        await mqtt_session(client, hub)
        self.assertEqual(client.subscribed, ['device/ABC/report'])
        self.assertEqual(client.published, [('device/ABC/request', PUSHALL)])
        self.assertEqual(hub.report['print']['gcode_state'], 'IDLE')

    async def test_without_a_serial_it_is_learnt_from_the_first_report(self):
        hub = Hub({})
        client = FakeClient([('device/XYZ/report', {'print': {'gcode_state': 'IDLE'}}),
                             ('device/XYZ/report', {'print': {'mc_percent': 5}}),
                             ('device/OTHER/report', {'print': {'gcode_state': 'RUNNING'}})])
        await mqtt_session(client, hub)
        self.assertEqual(client.subscribed, ['device/+/report'])
        self.assertEqual(client.published, [('device/XYZ/request', PUSHALL)], 'one request, to the learnt serial')
        self.assertEqual(hub.serial, 'XYZ')
        self.assertEqual(hub.report['print'], {'gcode_state': 'IDLE', 'mc_percent': 5}, "another device's report is ignored")

    async def test_a_learnt_serial_is_reused_on_reconnect(self):
        hub = Hub({})
        hub.serial = 'XYZ'
        client = FakeClient([])
        await mqtt_session(client, hub)
        self.assertEqual(client.subscribed, ['device/XYZ/report'])
        self.assertEqual(client.published, [('device/XYZ/request', PUSHALL)])


class Defaults(unittest.TestCase):
    def test_the_default_port(self):
        self.assertEqual(Config({}).listen, '0.0.0.0:8109')
        self.assertEqual(printer_server.MQTT_PORT, 8883)


if __name__ == '__main__':
    unittest.main()
