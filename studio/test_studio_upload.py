"""python3 -B -m unittest -q test_studio_upload.py"""
import os
import tempfile
import unittest
import urllib.error

import studio_upload
from studio_upload import Watcher, sent_files, studio_tmp_dirs


class Studio(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = self.tmp.name
        self.sent, self.log = [], []

    def tearDown(self):
        self.tmp.cleanup()

    def write(self, name='.2.0.3mf', project='Sat_Dec_12/12_00_10#1234#5', data=b'x' * 10, mtime=None):
        folder = os.path.join(self.root, project, 'Metadata')
        os.makedirs(folder, exist_ok=True)
        path = os.path.join(folder, name)
        with open(path, 'wb') as f:
            f.write(data)
        if mtime is not None:
            os.utime(path, (mtime, mtime))
        return path

    def watcher(self, send=None):
        def ok(path, dashboard, token):
            self.sent.append((path, dashboard, token))
            return b'{"file": "1.3mf"}'
        return Watcher([self.root], 'http://dash:8109', 'tok', send=send or ok, log=self.log.append)

    def test_only_the_sent_plate_not_its_config(self):
        sent = self.write('.2.0.3mf')
        self.write('.2.1_config.3mf')
        self.write('model.3mf')
        self.assertEqual(list(sent_files(self.root)), [sent])

    def test_a_new_file_is_sent_once_when_its_size_holds(self):
        w = self.watcher()
        w.start(1000)
        path = self.write()
        w.poll(2000)                      # first seen
        self.assertEqual(self.sent, [])
        w.poll(2000 + studio_upload.SETTLE)  # settled
        self.assertEqual(self.sent, [(path, 'http://dash:8109', 'tok')])
        w.poll(2010)
        self.assertEqual(len(self.sent), 1)

    def test_old_files_at_start_are_left_recent_ones_sent(self):
        now = 100000
        self.write(project='a/1', mtime=now - studio_upload.RECENT - 5)
        recent = self.write(project='b/2', mtime=now - 60)
        w = self.watcher()
        w.start(now)
        w.poll(now)
        w.poll(now + 2)
        self.assertEqual([p for p, _, _ in self.sent], [recent])

    def test_a_failed_send_is_retried_then_given_up(self):
        def down(path, dashboard, token):
            raise urllib.error.URLError('refused')
        w = self.watcher(send=down)
        w.start(0)
        self.write(mtime=10)
        w.poll(10)
        w.poll(12)
        self.assertEqual(len(w.failed), 1)
        w.poll(13)                                  # too soon to retry
        self.assertIn('will retry', self.log[-1])
        n = len(self.log)
        w.poll(13)
        self.assertEqual(len(self.log), n)
        w.poll(12 + studio_upload.GIVE_UP + 1)
        self.assertIn('gave up', self.log[-1])

    def test_a_refused_file_is_not_retried(self):
        def refused(path, dashboard, token):
            raise urllib.error.HTTPError('u', 400, 'bad', {}, None)
        w = self.watcher(send=refused)
        w.start(0)
        self.write(mtime=10)
        w.poll(10)
        w.poll(12)
        w.poll(100)
        self.assertEqual(sum('not sent' in line for line in self.log), 1)

    def test_studio_s_temp_folders(self):
        dirs = studio_tmp_dirs({'TMPDIR': '/var/folders/x/T/'}, uid=1000)
        self.assertEqual(dirs[0], '/run/user/1000/.flatpak/com.bambulab.BambuStudio/tmp/bamboo_model')
        self.assertIn('/var/folders/x/T/bamboo_model', dirs)
        self.assertIn('/tmp/bamboo_model', dirs)


if __name__ == '__main__':
    unittest.main()
