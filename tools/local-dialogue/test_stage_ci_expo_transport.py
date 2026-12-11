import json
from pathlib import Path
import tempfile
import unittest

from stage_ci_expo_transport import (
    BUTTON_FLAG, BUTTON_SOURCE, CONTINUITY_FLAG, CONTINUITY_SOURCE, ENTRY, EXPECTED, SOURCE,
    RSA_EXPO_FLAG, RSA_EXPO_SOURCE, stage,
)


class StageCiExpoTransportTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.package = self.root / "package.json"
        self.package.write_text('{"main":"expo-router/entry","name":"fixture","private":true}')
        source = self.root / SOURCE
        source.parent.mkdir(parents=True)
        source.write_bytes(b"synthetic CI-only entry bytes\n")

    def test_exact_environment_stages_entry_and_preserves_manifest_values(self):
        stage(self.root, EXPECTED)
        self.assertEqual((self.root / ENTRY).read_bytes(), (self.root / SOURCE).read_bytes())
        self.assertEqual(json.loads(self.package.read_text()),
                         {"main": str(ENTRY), "name": "fixture", "private": True})

    def test_each_gate_refuses_without_touching_the_checkout(self):
        before = self.package.read_bytes()
        for key in EXPECTED:
            with self.subTest(key=key):
                stage_env = {name: value for name, value in EXPECTED.items() if name != key}
                with self.assertRaisesRegex(ValueError, "isolated Android QA"):
                    stage(self.root, stage_env)
                self.assertFalse((self.root / ENTRY).exists())
                self.assertEqual(self.package.read_bytes(), before)

    def test_never_overwrites_an_existing_entry(self):
        (self.root / ENTRY).write_text("unchanged")
        with self.assertRaisesRegex(ValueError, "Refusing to overwrite"):
            stage(self.root, EXPECTED)
        self.assertEqual((self.root / ENTRY).read_text(), "unchanged")


    def test_explicit_button_mode_stages_only_the_manual_entry(self):
        manual = self.root / BUTTON_SOURCE
        manual.write_bytes(b"synthetic CI-only manual entry bytes\n")
        stage(self.root, {**EXPECTED, BUTTON_FLAG: "1"})
        self.assertEqual((self.root / ENTRY).read_bytes(), manual.read_bytes())
        self.assertEqual(json.loads(self.package.read_text())["main"], str(ENTRY))

    def test_button_mode_rejects_malformed_switch_and_missing_source(self):
        before = self.package.read_bytes()
        with self.assertRaisesRegex(ValueError, "Invalid isolated Expo button mode"):
            stage(self.root, {**EXPECTED, BUTTON_FLAG: "yes"})
        with self.assertRaises(FileNotFoundError):
            stage(self.root, {**EXPECTED, BUTTON_FLAG: "1"})
        self.assertFalse((self.root / ENTRY).exists())
        self.assertEqual(self.package.read_bytes(), before)

    def test_continuity_only_stages_the_automatic_two_turn_entry(self):
        continuity = self.root / CONTINUITY_SOURCE
        continuity.write_bytes(b"synthetic CI-only two-turn entry bytes\n")
        with self.assertRaisesRegex(ValueError, "Invalid isolated Expo continuity mode"):
            stage(self.root, {**EXPECTED, BUTTON_FLAG: "1", CONTINUITY_FLAG: "1"})
        self.assertFalse((self.root / ENTRY).exists())
        stage(self.root, {**EXPECTED, CONTINUITY_FLAG: "1"})
        self.assertEqual((self.root / ENTRY).read_bytes(), continuity.read_bytes())

    def test_isolated_rsa_entry_requires_automatic_mode_and_no_art_mode(self):
        rsa = self.root / RSA_EXPO_SOURCE
        rsa.write_bytes(b"synthetic CI-only Expo RSA entry bytes\n")
        for extra in ({RSA_EXPO_FLAG: "1"}, {
            RSA_EXPO_FLAG: "1", CONTINUITY_FLAG: "1", "DUALMIND_CI_ANDROID_RSA": "1",
        }):
            with self.assertRaisesRegex(ValueError, "Invalid isolated Expo RSA mode"):
                stage(self.root, {**EXPECTED, **extra})
        self.assertFalse((self.root / ENTRY).exists())
        stage(self.root, {**EXPECTED, RSA_EXPO_FLAG: "1", CONTINUITY_FLAG: "1"})
        self.assertEqual((self.root / ENTRY).read_bytes(), rsa.read_bytes())
