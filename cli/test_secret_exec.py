import os
import sys
import unittest
from unittest.mock import patch

import dnt


class SecretExec(unittest.TestCase):
    def run_command(self, responses):
        with patch.object(dnt, "invoke", side_effect=responses):
            return dnt.main(["secrets", "exec", "--project", "PT", "--secret", "sandbox", "--",
                             sys.executable, "-c",
                             "import os,sys;sys.exit(7 if os.environ.get('DNT_SECRET_TEST_KEY')=='fixture' else 8)"])

    def test_child_only(self):
        with patch.dict(os.environ, {"DNT_SECRET_TEST_KEY": "old"}):
            self.assertEqual(7, self.run_command([{"items": [], "nextCursor":"next"},
                {"items":[{"name":"sandbox","id":"id"}]}, {"fields":{"test-key":"fixture"}}]))
            self.assertEqual("old", os.environ["DNT_SECRET_TEST_KEY"])

    def test_reject_collisions_and_ambiguity(self):
        item = {"name":"sandbox","id":"id"}
        with patch.object(dnt.subprocess, "run") as run:
            self.assertTrue(self.run_command([{"items":[item,item]}]))
            self.assertTrue(self.run_command([{"items":[item]}, {"fields":{"a-b":"1","a.b":"2"}}]))
            run.assert_not_called()
