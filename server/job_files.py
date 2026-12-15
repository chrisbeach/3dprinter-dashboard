"""The sliced files Bambu Studio sent the printer, as studio/studio_upload.py uploads them, and which job each is.

An upload carries no job name: Studio's sent file does not say what the printer will call the job. So uploads wait,
unclaimed, until the printer starts a job; that job claims the newest unclaimed upload from the last MATCH_HOURS whose
layer count is the printer's (`match`). The claim is kept, so the job's hologram and heat map outlast a restart and the
end of the print, and a reprint from the printer's own menu finds its file again.

On disk, in PRINTER_DATA_DIR/jobs/: one <received ms>.3mf per upload, the newest KEEP of them, and index.json:
{"uploads": [{"file", "received", "layers"}], "claims": {job name: file}}.
"""
import json
import logging
import os
import threading

import gcode

log = logging.getLogger('3dprinter-dashboard')

KEEP = 20               # uploads kept
MATCH_HOURS = 6         # an upload older than this is not claimed by a job just starting
CACHE = 3               # files whose answers are kept in memory


class JobFiles:
    def __init__(self, data_dir, keep=KEEP):
        self.folder = os.path.join(data_dir, 'jobs')
        self.keep = keep
        self.lock = threading.Lock()
        self.reading = threading.Lock()
        self.answers = {}   # file -> {'toolpath', 'plan', 'settings'}
        self.index = {'uploads': [], 'claims': {}}
        try:
            with open(os.path.join(self.folder, 'index.json')) as f:
                index = json.load(f)
            self.index = {'uploads': list(index.get('uploads') or []), 'claims': dict(index.get('claims') or {})}
        except (OSError, ValueError, AttributeError):
            pass
        self._forget_missing()

    def path(self, name):
        return os.path.join(self.folder, name)

    def _save(self):
        os.makedirs(self.folder, exist_ok=True)
        tmp = self.path('index.json.tmp')
        with open(tmp, 'w') as f:
            json.dump(self.index, f, indent=1)
        os.replace(tmp, self.path('index.json'))

    def _forget_missing(self):
        uploads = [u for u in self.index['uploads'] if os.path.isfile(self.path(u['file']))]
        kept = {u['file'] for u in uploads}
        self.index = {'uploads': uploads, 'claims': {job: f for job, f in self.index['claims'].items() if f in kept}}

    def add(self, upload_path, received):
        """Keep the 3MF at `upload_path` (moved in) as an upload received at `received` (unix s); returns its entry.
        Raises ValueError, and keeps nothing, when the file is not a sliced 3MF."""
        sent = gcode.read_sent(upload_path)
        entry = {'file': f'{int(received * 1000)}.3mf', 'received': received, 'layers': gcode.total_layers(sent.gcode)}
        with self.lock:
            os.makedirs(self.folder, exist_ok=True)
            os.replace(upload_path, self.path(entry['file']))
            self.index['uploads'].append(entry)
            for old in self.index['uploads'][:-self.keep]:
                os.remove(self.path(old['file']))
            self.index['uploads'] = self.index['uploads'][-self.keep:]
            self._forget_missing()
            self._save()
        log.info('job file: %s, %s layers', entry['file'], entry['layers'])
        return entry

    def match(self, job, layers, now):
        """The printer is running `job` (`layers` layers, if it says): claim it the newest unclaimed upload of the last
        MATCH_HOURS with that many layers, unless it has one. Returns the job's file, or None."""
        if not job:
            return None
        with self.lock:
            if job in self.index['claims']:
                return self.index['claims'][job]
            claimed = set(self.index['claims'].values())
            for entry in reversed(self.index['uploads']):
                if entry['file'] in claimed or now - entry['received'] > MATCH_HOURS * 3600:
                    continue
                if layers and entry['layers'] and layers != entry['layers']:
                    continue
                self.index['claims'][job] = entry['file']
                self._save()
                log.info('job file: %s is %r', entry['file'], job)
                return entry['file']
        return None

    def answers_for(self, job):
        """{'toolpath', 'plan', 'settings'} of the job's file (read once, slowly: call off the event loop), or None
        when the job has no file."""
        with self.reading:  # the page asks for the plan and the toolpath together: read the file once
            with self.lock:
                name = self.index['claims'].get(job)
                if name is None:
                    return None
                if name in self.answers:
                    return self.answers[name]
            try:
                sent = gcode.read_sent(self.path(name))
                answers = {'toolpath': gcode.walls(sent.gcode), 'plan': gcode.plan_answer(gcode.plan(sent.gcode), gcode.filament_use(sent.gcode)),
                           'settings': gcode.settings(gcode.config(sent.gcode), sent.info)}
            except (OSError, ValueError) as err:
                log.warning('job file %s is unreadable: %s', name, err)
                answers = {'toolpath': None, 'plan': None, 'settings': None}
            with self.lock:
                if len(self.answers) >= CACHE:
                    self.answers.clear()
                self.answers[name] = answers
            return answers
