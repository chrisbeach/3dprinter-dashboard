"""The printer's name and model, as it announces itself on the LAN.

A Bambu Lab printer broadcasts an SSDP-style NOTIFY to UDP port 2021 every few seconds:

    NOTIFY * HTTP/1.1
    Location: 192.168.1.170
    USN: 093800000000001                  <- its serial
    DevModel.bambu.com: O1S               <- its model, as Bambu's code for it
    DevName.bambu.com: Workshop Printer   <- the name its owner gave it in Bambu Studio or Handy
    DevVersion.bambu.com: 01.03.00.00

`parse` reads one; `listen` keeps the newest from this printer (by its serial, or its address) on the hub.
"""
import asyncio
import logging
import socket

log = logging.getLogger('3dprinter-dashboard')

PORT = 2021

# Bambu's model codes → the models' names (Bambu Studio's printers/<code>.json display_name, less "Bambu Lab ")
MODELS = {
    'BL-P001': 'X1 Carbon', 'BL-P002': 'X1', 'C11': 'P1P', 'C12': 'P1S', 'C13': 'X1E', 'N1': 'A1 mini', 'N2S': 'A1',
    'N6': 'X2D', 'N7': 'P2S', 'N9': 'A2L', 'N10': 'H3C', 'O1C': 'H2C', 'O1C2': 'H2C', 'O1D': 'H2D', 'O1E': 'H2D Pro',
    'O1S': 'H2S',
}


def parse(datagram):
    """One announcement → {serial, name, model}; None for anything else. `model` is the model's name (H2S),
    or Bambu's code for a model not in MODELS; `name` and `model` are None when it leaves them out."""
    try:
        lines = datagram.decode('utf-8').splitlines()
    except UnicodeDecodeError:
        return None
    if not lines or not lines[0].startswith('NOTIFY'):
        return None
    head = {}
    for line in lines[1:]:
        key, sep, value = line.partition(':')
        if sep:
            head[key.strip().lower()] = value.strip()
    if 'bambulab' not in head.get('nt', '') or not head.get('usn'):
        return None
    code = head.get('devmodel.bambu.com') or None
    return {'serial': head['usn'], 'name': head.get('devname.bambu.com') or None,
            'model': MODELS.get(code, code)}


class Listener(asyncio.DatagramProtocol):
    """Puts this printer's announcements on hub.device {name, model}: the one with hub.serial, or before that is known,
    the one sent from `host`."""

    def __init__(self, hub, host):
        self.hub, self.host = hub, host

    def datagram_received(self, data, addr):
        seen = parse(data)
        if not seen or not (seen['serial'] == self.hub.serial or (self.hub.serial is None and addr[0] == self.host)):
            return
        device = {'name': seen['name'], 'model': seen['model']}
        if device != self.hub.device:
            log.info('printer announces itself as %s (%s)', device['name'], device['model'])
            self.hub.device = device
            self.hub.notify()


async def listen(hub, host):
    """Hear the printer's announcements until cancelled. Shares the port with anything else that listens for them."""
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    if hasattr(socket, 'SO_REUSEPORT'):
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEPORT, 1)
    try:
        sock.bind(('', PORT))
    except OSError as err:
        sock.close()
        log.warning('not listening for the printer\'s name on UDP %d: %s', PORT, err)
        return
    transport, _ = await asyncio.get_running_loop().create_datagram_endpoint(lambda: Listener(hub, host), sock=sock)
    try:
        await asyncio.Future()
    finally:
        transport.close()
