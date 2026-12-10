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
