"""Stable selectors for the normal Android QA diagnostics screen."""
from pathlib import Path
import sys
import unittest
import xml.etree.ElementTree as ET

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import android_qa_emulator_smoke as smoke


def node(*, package=smoke.QA, selector="", bounds="[10,12][20,22]", enabled="true", text=""):
    return ET.Element("node", {"package": package, "resource-id": selector, "bounds": bounds,
                               "clickable": "true", "enabled": enabled, "text": text})


class AndroidQaSelectorsTest(unittest.TestCase):
    def tree(self, *children):
        root = ET.Element("hierarchy")
        root.extend(children)
        return root

    def test_selects_qa_button_instead_of_a_localized_label_or_foreign_id(self):
        for selector in ("dualmind-local-text-check", f"{smoke.QA}:id/dualmind-local-text-check"):
            with self.subTest(selector=selector):
                root = self.tree(node(text="Local text check", bounds="[60,60][80,80]"),
                                 node(selector=selector, package="other.app"),
                                 node(selector=selector, text="Different language"))
                self.assertEqual(smoke.point(root, smoke.TEXT_PROBE), (15, 17))

    def test_does_not_fall_back_to_another_button_if_id_is_disabled_or_ambiguous(self):
        selector = "dualmind-local-text-check"
        label = node(text="Local text check")
        self.assertIsNone(smoke.point(self.tree(node(selector=selector, enabled="false"), label), smoke.TEXT_PROBE))
        self.assertIsNone(smoke.point(self.tree(node(selector=selector), node(selector=selector), label), smoke.TEXT_PROBE))

    def test_retains_old_label_fallback_for_installed_qa(self):
        self.assertEqual(smoke.point(self.tree(node(text="Локальный текстовый тест")), smoke.TEXT_PROBE), (15, 17))
