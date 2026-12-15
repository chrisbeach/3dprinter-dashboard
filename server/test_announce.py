"""python3 -B -m unittest -q test_announce.py"""
import asyncio
import socket
import unittest

import announce
from printer_server import Hub

# as an H2S sends it (firmware 01.03), to UDP 2021
H2S = (b'NOTIFY * HTTP/1.1\r\nHost: 239.255.255.250:1990\r\nServer: UPnP/1.0\r\nLocation: 192.168.1.170\r\n'
       b'NT: urn:bambulab-com:device:3dprinter:1\r\nNTS: ssdp:alive\r\nUSN: 093800000000001\r\nCache-Control: max-age=1800\r\n'
       b'DevModel.bambu.com: O1S\r\nDevName.bambu.com: Workshop Printer\r\nDevConnect.bambu.com: cloud\r\n'
       b'DevBind.bambu.com: occupied\r\nDevseclink.bambu.com: secure\r\nDevInf.bambu.com: wlan0\r\n'
       b'DevVersion.bambu.com: 01.03.00.00\r\nDevCap.bambu.com: 1\r\n\r\n')


class Parse(unittest.TestCase):
    def test_an_h2s(self):
        self.assertEqual(announce.parse(H2S), {'serial': '093800000000001', 'name': 'Workshop Printer', 'model': 'H2S'})

    def test_a_model_not_known_keeps_its_code(self):
        self.assertEqual(announce.parse(H2S.replace(b'O1S', b'Z9'))['model'], 'Z9')

    def test_no_name(self):
        self.assertIsNone(announce.parse(H2S.replace(b'DevName.bambu.com: Workshop Printer\r\n', b''))['name'])

    def test_anything_else(self):
        for other in (b'M-SEARCH * HTTP/1.1\r\nST: ssdp:all\r\n\r\n', H2S.replace(b'bambulab-com', b'example'), b'\xff\xfe', b''):
            self.assertIsNone(announce.parse(other), other)


class Listener(unittest.TestCase):
    def test_this_printer_by_its_serial(self):
        hub = Hub()
        hub.serial = '093800000000001'
        announce.Listener(hub, '10.0.0.9').datagram_received(H2S, ('192.168.1.170', 2021))
        self.assertEqual(hub.device, {'name': 'Workshop Printer', 'model': 'H2S'})
        self.assertEqual(hub.state(0)['device'], {'name': 'Workshop Printer', 'model': 'H2S'})

    def test_another_printer(self):
        hub = Hub()
        hub.serial = '093800000000002'
        announce.Listener(hub, '192.168.1.170').datagram_received(H2S, ('192.168.1.170', 2021))
        self.assertIsNone(hub.device)

    def test_by_its_address_until_the_serial_is_known(self):
        hub = Hub()
        listener = announce.Listener(hub, '192.168.1.170')
        listener.datagram_received(H2S.replace(b'093800000000001', b'OTHER'), ('192.168.1.171', 2021))
        self.assertIsNone(hub.device)
        listener.datagram_received(H2S, ('192.168.1.170', 2021))
        self.assertEqual(hub.device['model'], 'H2S')


class Listen(unittest.IsolatedAsyncioTestCase):
    async def test_hears_a_broadcast(self):
        hub = Hub()
        hub.serial = '093800000000001'
        task = asyncio.ensure_future(announce.listen(hub, None))
        await asyncio.sleep(0.1)
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.sendto(H2S, ('127.0.0.1', announce.PORT))
        for _ in range(50):
            if hub.device:
                break
            await asyncio.sleep(0.02)
        task.cancel()
        self.assertEqual(hub.device, {'name': 'Workshop Printer', 'model': 'H2S'})


if __name__ == '__main__':
    unittest.main()
