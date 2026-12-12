#!/usr/bin/env python3
"""Configuration from environment variables, with an optional .env file. Standard library only.

    python3 printer_config.py go2rtc-streams [OUT]   write go2rtc's stream config (it holds the access code) to OUT,
                                                     default PRINTER_DATA_DIR/go2rtc-streams.yaml; print its path

The .env file is PRINTER_ENV_FILE, else .env at the repository root. It holds KEY=VALUE lines; blank lines and
lines starting with # are skipped, an `export ` prefix and matching outer quotes are dropped. A variable already
set in the environment wins over the file. .env.example lists every variable.
"""
import os
import sys

SERVER_DIR = os.path.dirname(os.path.abspath(__file__))
REPO_DIR = os.path.dirname(SERVER_DIR)
DEFAULT_LISTEN = '0.0.0.0:8109'
DEFAULT_CODE_FILE = '~/.config/bambu/access-code'
DEFAULT_DATA_DIR = '~/.local/share/3dprinter-dashboard'
# The plan and toolpath this service answers itself, from the files studio/studio_upload.py sends it (relative to the
# page, so they work behind a proxy). PRINTER_PLAN_URL / PRINTER_TOOLPATH_URL point the page at another service instead.
BUILT_IN_PLAN = 'printer/plan'
BUILT_IN_TOOLPATH = 'printer/toolpath'
DEFAULT_GO2RTC_WS = 'http://127.0.0.1:1985/api/ws?src=printer'
CAMERA_PORT = 322   # the printer's RTSPS camera


class ConfigError(Exception):
    pass


def parse_env_file(text):
    """KEY=VALUE lines → dict."""
    out = {}
    for number, raw in enumerate(text.splitlines(), 1):
        line = raw.strip()
        if not line or line.startswith('#'):
            continue
        if line.startswith('export '):
            line = line[len('export '):].lstrip()
        key, sep, value = line.partition('=')
        key, value = key.strip(), value.strip()
        if not sep or not key.replace('_', 'A').isalnum() or key[0].isdigit():
            raise ConfigError(f'.env line {number}: expected KEY=VALUE')
        if len(value) >= 2 and value[0] == value[-1] and value[0] in '"\'':
            value = value[1:-1]
        out[key] = value
    return out


def load_env_file(environ=None, path=None):
    """Add the .env file's variables to `environ` (default os.environ) where they are not already set.
    Returns the file read, or None. A missing default file is fine; a missing PRINTER_ENV_FILE is an error."""
    environ = os.environ if environ is None else environ
    explicit = path or environ.get('PRINTER_ENV_FILE')
    path = os.path.expanduser(explicit) if explicit else os.path.join(REPO_DIR, '.env')
    try:
        with open(path, encoding='utf-8') as f:
            values = parse_env_file(f.read())
    except FileNotFoundError:
        if explicit:
            raise ConfigError(f'no env file at {path}') from None
        return None
    for key, value in values.items():
        environ.setdefault(key, value)
    return path


class Config:
    """The settings, read once from an environment mapping."""

    def __init__(self, env=None):
        env = os.environ if env is None else env

        def get(name, default=None):
            value = (env.get(name) or '').strip()
            return value or default

        self.host = get('PRINTER_HOST')
        self.serial = get('PRINTER_SERIAL')
        self.access_code_env = get('PRINTER_ACCESS_CODE')
        self.code_file = os.path.expanduser(get('PRINTER_CODE_FILE', DEFAULT_CODE_FILE))
        self.listen = get('PRINTER_LISTEN', DEFAULT_LISTEN)
        self.web_dir = os.path.abspath(os.path.expanduser(get('PRINTER_WEB_DIR', os.path.join(REPO_DIR, 'web'))))
        self.data_dir = os.path.expanduser(get('PRINTER_DATA_DIR', DEFAULT_DATA_DIR))
        self.fault_texts = os.path.expanduser(get('PRINTER_FAULT_TEXTS', os.path.join(SERVER_DIR, 'hms_en.json')))
        self.go2rtc_ws = get('PRINTER_GO2RTC_WS', DEFAULT_GO2RTC_WS)
        self.write_token = get('PRINTER_WRITE_TOKEN')
        self.name = get('PRINTER_NAME')
        self.plan_url = get('PRINTER_PLAN_URL')
        self.toolpath_url = get('PRINTER_TOOLPATH_URL')
        prometheus, query = get('PRINTER_POWER_PROMETHEUS'), get('PRINTER_POWER_QUERY')
        self.power = {
            'prometheus': prometheus, 'query': query, 'ageQuery': get('PRINTER_POWER_AGE_QUERY'),
            'label': get('PRINTER_POWER_LABEL'), 'unit': get('PRINTER_POWER_UNIT'),
        } if prometheus and query else None

    def access_code(self):
        """PRINTER_ACCESS_CODE, else the contents of PRINTER_CODE_FILE (read on each call)."""
        if self.access_code_env:
            return self.access_code_env
        try:
            with open(self.code_file) as f:
                code = f.read().strip()
        except OSError as err:
            raise ConfigError(f'no access code: set PRINTER_ACCESS_CODE or put it in {self.code_file} ({err.strerror})') from None
        if not code:
            raise ConfigError(f'no access code: {self.code_file} is empty')
        return code

    def check_printer(self):
        """Raise ConfigError unless the printer's address and access code are both available."""
        if not self.host:
            raise ConfigError("PRINTER_HOST is not set: give the printer's LAN address (environment or .env)")
        self.access_code()

    def client_config(self):
        """GET /config.json."""
        return {'name': self.name, 'plan': self.plan_url or BUILT_IN_PLAN, 'toolpath': self.toolpath_url or BUILT_IN_TOOLPATH,
                'power': self.power}

    def go2rtc_streams(self):
        """go2rtc's stream for the camera. rtspx:// is RTSPS without certificate checks (the printer's CA is Bambu's own)."""
        self.check_printer()
        return f'streams:\n  printer: "rtspx://bblp:{self.access_code()}@{self.host}:{CAMERA_PORT}/streaming/live/1"\n'


def write_private(path, text):
    """Write `text` to `path`, readable by the owner only."""
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, 'w') as f:
        f.write(text)
    os.chmod(path, 0o600)


def main(argv):
    if len(argv) not in (2, 3) or argv[1] != 'go2rtc-streams':
        sys.exit('usage: ' + __doc__.strip().split('\n\n')[1].strip())
    try:
        load_env_file()
        config = Config()
        out = os.path.abspath(argv[2] if len(argv) == 3 else os.path.join(config.data_dir, 'go2rtc-streams.yaml'))
        os.makedirs(os.path.dirname(out), mode=0o700, exist_ok=True)
        write_private(out, config.go2rtc_streams())
    except ConfigError as err:
        sys.exit(f'3dprinter-dashboard: {err}')
    print(out)


if __name__ == '__main__':
    main(sys.argv)
