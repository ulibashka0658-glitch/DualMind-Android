from pathlib import Path
import runpy
import tempfile
import unittest
import warnings
import zipfile

VERIFIER = Path(__file__).resolve().parents[1] / "verify-apk-text-qa.py"
verify = runpy.run_path(str(VERIFIER))["verify"]
BUNDLE = "assets/index.android.bundle"
ENDPOINT = b"http://127.0.0.1:18766/completed"


class VerifyApkTextQaTest(unittest.TestCase):
    def make_apk(self, root, entries):
        path = root / "example.apk"
        with zipfile.ZipFile(path, "w", compression=zipfile.ZIP_DEFLATED) as archive:
            for name, value in entries:
                archive.writestr(name, value)
        return path

    def test_isolation_in_both_variants(self):
        with tempfile.TemporaryDirectory() as work:
            for marker in (ENDPOINT, ENDPOINT.decode("ascii").encode("utf-16le")):
                with self.subTest(marker=marker):
                    apk = self.make_apk(Path(work), [(BUNDLE, b"\x00fixture\x00" + marker)])
                    verify(apk, True)
                    with self.assertRaisesRegex(ValueError, "endpoint mismatch"):
                        verify(apk, False)
            apk = self.make_apk(Path(work), [(BUNDLE, b"normal"), ("assets/unrelated", ENDPOINT)])
            verify(apk, False)
            with self.assertRaisesRegex(ValueError, "endpoint mismatch"):
                verify(apk, True)

    def test_missing_empty_or_ambiguous_bundle_fails_closed(self):
        with tempfile.TemporaryDirectory() as work:
            for entries in ([], [(BUNDLE, b"")], [(BUNDLE, b"x"), (BUNDLE, b"y")]):
                with self.subTest(entries=entries), warnings.catch_warnings():
                    warnings.simplefilter("ignore", UserWarning)
                    apk = self.make_apk(Path(work), entries)
                    with self.assertRaisesRegex(ValueError, "Expected one bounded"):
                        verify(apk, False)

    def test_button_marker_must_match_only_the_manual_transport_variant(self):
        transport = b"DUALMIND_CI_EXPO_TRANSPORT_V1"
        with tempfile.TemporaryDirectory() as work:
            for encoding in ("ascii", "utf-16le"):
                with self.subTest(encoding=encoding):
                    button = "DUALMIND_CI_EXPO_BUTTON_V1".encode(encoding)
                    apk = self.make_apk(Path(work), [(BUNDLE, ENDPOINT + transport + button)])
                    verify(apk, True, True, True)
                    with self.assertRaisesRegex(ValueError, "button entry mismatch"):
                        verify(apk, True, True)
                    apk = self.make_apk(Path(work), [(BUNDLE, ENDPOINT + transport)])
                    with self.assertRaisesRegex(ValueError, "button entry mismatch"):
                        verify(apk, True, True, True)
                    apk = self.make_apk(Path(work), [(BUNDLE, button)])
                    for qa in (False, True):
                        with self.assertRaisesRegex(ValueError, "button entry mismatch"):
                            verify(apk, qa)

    def test_continuity_marker_only_in_automatic_two_turn_transport(self):
        transport = b"DUALMIND_CI_EXPO_TRANSPORT_V1"
        with tempfile.TemporaryDirectory() as work:
            for encoding in ("ascii", "utf-16le"):
                with self.subTest(encoding=encoding):
                    marker = "DUALMIND_CI_EXPO_CONTINUITY_V1".encode(encoding)
                    apk = self.make_apk(Path(work), [(BUNDLE, ENDPOINT + transport + marker)])
                    verify(apk, True, True, False, True)
                    with self.assertRaisesRegex(ValueError, "continuity entry mismatch"):
                        verify(apk, True, True)
                    button = b"DUALMIND_CI_EXPO_BUTTON_V1"
                    apk = self.make_apk(Path(work), [(BUNDLE, ENDPOINT + transport + marker + button)])
                    with self.assertRaisesRegex(ValueError, "continuity entry mismatch"):
                        verify(apk, True, True, True, True)

    def test_rsa_bundle_has_only_the_network_free_entry(self):
        marker = b"DUALMIND_CI_ANDROID_RSA_EXPO_V1"
        with tempfile.TemporaryDirectory() as work:
            apk = self.make_apk(Path(work), [(BUNDLE, marker)])
            verify(apk, True, True, False, True, True)
            with self.assertRaisesRegex(ValueError, "RSA entry mismatch"):
                verify(apk, False)
            for forbidden in (ENDPOINT, b"DUALMIND_CI_EXPO_TRANSPORT_V1"):
                apk = self.make_apk(Path(work), [(BUNDLE, marker + forbidden)])
                with self.assertRaisesRegex(ValueError, "mismatch"):
                    verify(apk, True, True, False, True, True)
