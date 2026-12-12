"""python3 -B -m unittest -q test_job_files.py"""
import os
import tempfile
import unittest

import job_files
from fake_sliced import sliced_3mf
from job_files import JobFiles


class JobFilesTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.files = JobFiles(self.tmp.name)

    def tearDown(self):
        self.tmp.cleanup()

    def upload(self, at, layers=5, files=None):
        path = os.path.join(self.tmp.name, f'up-{at}.part')
        with open(path, 'wb') as f:
            f.write(sliced_3mf(layers=layers))
        return (files or self.files).add(path, at)

    def test_a_job_claims_the_newest_upload_with_its_layer_count(self):
        self.upload(1000, layers=5)
        newest_five = self.upload(1010, layers=5)['file']
        self.upload(1020, layers=9)
        self.assertEqual(self.files.match('box', 5, 1030), newest_five)
        self.assertEqual(self.files.match('box', 5, 9999), newest_five)  # kept: the claim is the job's

    def test_a_claimed_upload_is_not_claimed_again(self):
        self.upload(1000, layers=5)
        self.files.match('first', 5, 1010)
        self.assertIsNone(self.files.match('second', 5, 1020))

    def test_without_a_layer_count_the_newest_unclaimed(self):
        self.upload(1000, layers=5)
        newest = self.upload(1010, layers=8)['file']
        self.assertEqual(self.files.match('job', None, 1020), newest)

    def test_an_old_upload_is_not_claimed(self):
        self.upload(1000)
        self.assertIsNone(self.files.match('job', 5, 1000 + job_files.MATCH_HOURS * 3600 + 1))

    def test_claims_outlast_a_restart(self):
        self.upload(1000)
        name = self.files.match('job', 5, 1010)
        again = JobFiles(self.tmp.name)
        self.assertEqual(again.match('job', 5, 99999), name)
        self.assertEqual(again.answers_for('job')['toolpath']['layers'][-1], 1.0)

    def test_only_the_newest_are_kept(self):
        files = JobFiles(self.tmp.name, keep=2)
        first = self.upload(1000, files=files)['file']
        files.match('old', 5, 1001)
        self.upload(1010, files=files)
        self.upload(1020, files=files)
        self.assertFalse(os.path.exists(files.path(first)))
        self.assertIsNone(files.answers_for('old'))  # its claim went with it

    def test_answers(self):
        self.upload(1000)
        self.files.match('job', 5, 1010)
        answers = self.files.answers_for('job')
        self.assertEqual(answers['settings']['weight'], 12.5)
        self.assertEqual(len(answers['plan']['slowness']), 5)
        self.assertEqual(answers['toolpath']['bounds'][3], 120.0)
        self.assertIsNone(self.files.answers_for('another job'))

    def test_a_file_that_is_not_sliced_is_refused_and_not_kept(self):
        path = os.path.join(self.tmp.name, 'junk.part')
        with open(path, 'wb') as f:
            f.write(b'junk')
        with self.assertRaises(ValueError):
            self.files.add(path, 1000)
        self.assertEqual(self.files.index['uploads'], [])


if __name__ == '__main__':
    unittest.main()
