import contextlib
import io
from pathlib import Path
import tempfile
import unittest

from android_custom_tabs_capability import LIMIT, classify, main


class AndroidCustomTabsCapabilityTest(unittest.TestCase):
    def test_only_same_package_counts(self):
        activities = "com.example.browser/.OpenUrl\ncom.other/.View\n"
        self.assertEqual(classify(activities, "com.example.browser/.TabsService\r\n"), "candidate-present")
        self.assertEqual(classify(activities, "com.example.browser.fake/.TabsService"), "no-candidate")

    def test_explicit_no_matches_are_distinct_from_unknown_output(self):
        self.assertEqual(classify("No activities found", "No services found"), "no-candidate")
        self.assertEqual(classify("com.example/.OpenUrl", "No services found"), "no-candidate")
        self.assertEqual(classify("No activities found", "com.example/.Tabs"), "no-candidate")
        for failed in ("", "Error: package manager is unavailable", "1 services found:"):
            self.assertEqual(classify("No activities found", failed), "inconclusive")

    def test_mixed_or_oversized_output_is_not_trusted(self):
        view = "com.example/.OpenUrl"
        for failed in ("No services found\ncom.example/.Tabs", "com.example/.Tabs\nerror", "x" * (LIMIT + 1)):
            self.assertEqual(classify(view, failed), "inconclusive")


    def test_https_candidate_cannot_stand_in_for_loopback(self):
        with tempfile.TemporaryDirectory() as directory:
            web, local, service = (Path(directory) / file for file in ("web", "local", "service"))
            web.write_text("com.example/.View", encoding="ascii")
            local.write_text("No activities found", encoding="ascii")
            service.write_text("com.example/.Tabs", encoding="ascii")
            output = io.StringIO()
            with contextlib.redirect_stdout(output):
                self.assertEqual(main([str(web), str(local), str(service)]), 0)
            self.assertEqual(output.getvalue(), "Android Custom Tabs capability (shell): "
                             "https=candidate-present loopback=no-candidate\n")

    def test_failed_query_only_invalidates_the_result_that_depends_on_it(self):
        with tempfile.TemporaryDirectory() as directory:
            web, local, service = (Path(directory) / file for file in ("web", "local", "service"))
            local.write_text("com.example/.View", encoding="ascii")
            service.write_text("com.example/.Tabs", encoding="ascii")
            args = [str(web), str(local), str(service)]
            for shared_failure, expected in ((False, "candidate-present"), (True, "inconclusive")):
                if shared_failure:
                    service.write_bytes(bytes([255]))
                output = io.StringIO()
                with contextlib.redirect_stdout(output):
                    self.assertEqual(main(args), 0)
                self.assertEqual(output.getvalue(), "Android Custom Tabs capability (shell): "
                                 f"https=inconclusive loopback={expected}\n")
