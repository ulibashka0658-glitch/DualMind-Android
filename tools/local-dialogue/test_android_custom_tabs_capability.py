import unittest

from android_custom_tabs_capability import LIMIT, classify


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
