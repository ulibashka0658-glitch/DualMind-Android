from pathlib import Path
import runpy
import tempfile
import unittest
import warnings
import zipfile

VERIFIER = Path(__file__).resolve().parents[1] / "verify-apk-text-qa.py"
module = runpy.run_path(str(VERIFIER))
verify = module["verify"]
BUNDLE = "assets/index.android.bundle"
ENDPOINT = b"http://127.0.0.1:18766/completed"
RSA = b"DUALMIND_CI_ANDROID_RSA_EXPO_V1"
SLUG = b"fixture:android-rsa"
GRANT = b"dualmind.synthetic.grant"
CONSENT = b"Offline consent preflight fixture mismatch"
SECURE_STORE = b"Isolated SecureStore fixture mismatch"
DEX = b"dex\n035\x00"
TAG = b"\x0cDualMindQaRn\x00"


class VerifyApkTextQaTest(unittest.TestCase):
    def make_apk(self, root, entries, *, dexes=None):
        path = root / "example.apk"
        with zipfile.ZipFile(path, "w", compression=zipfile.ZIP_DEFLATED) as archive:
            for name, value in entries + (dexes if dexes is not None else [("classes.dex", DEX)]):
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
        with tempfile.TemporaryDirectory() as work:
            for encoding in ("ascii", "utf-16le"):
                literals = b"\x01".join(word.decode().encode(encoding) for word in (SLUG, GRANT, CONSENT, SECURE_STORE))
                signed_fixture = RSA + b"\x01" + literals
                qa_dexes = [("classes.dex", DEX), ("classes2.dex", DEX + TAG)]
                apk = self.make_apk(Path(work), [(BUNDLE, signed_fixture)], dexes=qa_dexes)
                verify(apk, True, True, False, True, True)
                with self.assertRaisesRegex(ValueError, "Native React observer mismatch"):
                    verify(apk, False)
                for forbidden in (ENDPOINT, b"DUALMIND_CI_EXPO_TRANSPORT_V1"):
                    apk = self.make_apk(Path(work), [(BUNDLE, signed_fixture + forbidden)], dexes=qa_dexes)
                    with self.assertRaisesRegex(ValueError, "mismatch"):
                        verify(apk, True, True, False, True, True)

    def test_secure_store_marker_required_in_rsa_and_forbidden_in_other_bundles(self):
        with tempfile.TemporaryDirectory() as work:
            apk = self.make_apk(Path(work), [(BUNDLE, RSA + SLUG + GRANT + CONSENT)],
                                dexes=[("classes.dex", DEX + TAG)])
            with self.assertRaisesRegex(ValueError, "SecureStore fixture mismatch"):
                verify(apk, True, True, False, True, True)
            for bundle, qa in [(SECURE_STORE, False), (ENDPOINT + SECURE_STORE, True)]:
                apk = self.make_apk(Path(work), [(BUNDLE, bundle)])
                with self.assertRaisesRegex(ValueError, "SecureStore fixture mismatch"):
                    verify(apk, qa)

    def test_missing_and_leaked_catalog_literals_fail_independently_of_entry(self):
        with tempfile.TemporaryDirectory() as work:
            for literal in (SLUG, GRANT):
                for qa in (False, True):
                    bundle = (ENDPOINT if qa else b"normal") + literal
                    apk = self.make_apk(Path(work), [(BUNDLE, bundle)])
                    with self.assertRaisesRegex(ValueError, "Catalog fixture mismatch"):
                        verify(apk, qa)
                apk = self.make_apk(Path(work), [(BUNDLE, RSA + literal)], dexes=[("classes.dex", DEX + TAG)])
                with self.assertRaisesRegex(ValueError, "Catalog fixture mismatch"):
                    verify(apk, True, True, False, True, True)

    def test_observer_detected_across_a_read_boundary_and_only_in_dex(self):
        with tempfile.TemporaryDirectory() as work:
            content = DEX + b"x" * (64 * 1024 - len(DEX) - 4) + TAG
            apk = self.make_apk(Path(work), [(BUNDLE, b"normal")],
                                dexes=[("classes.dex", DEX), ("classes10.dex", content)])
            with self.assertRaisesRegex(ValueError, "Native React observer mismatch"):
                verify(apk, False)
            apk = self.make_apk(Path(work), [(BUNDLE, b"normal"), ("assets/unrelated", TAG)],
                                dexes=[("classes.dex", DEX + b"\x0dDualMindQaRnx\x00")])
            verify(apk, False)
            apk = self.make_apk(Path(work), [(BUNDLE, RSA + SLUG + GRANT)])
            with self.assertRaisesRegex(ValueError, "Native React observer mismatch"):
                verify(apk, True, True, False, True, True)

    def test_ambiguous_or_missing_dex_rejected(self):
        with tempfile.TemporaryDirectory() as work, warnings.catch_warnings():
            warnings.simplefilter("ignore", UserWarning)
            for dexes in ([], [("classes.dex", DEX), ("classes.dex", DEX)], [("classes.dex", b"")]):
                apk = self.make_apk(Path(work), [(BUNDLE, b"normal")], dexes=dexes)
                with self.assertRaisesRegex(ValueError, "Expected distinct bounded"):
                    verify(apk, False)

    def test_field_profile_requires_marker_catalog_and_no_emulator_entry(self):
        with tempfile.TemporaryDirectory() as work:
            for encoding in ("ascii", "utf-16le"):
                with self.subTest(encoding=encoding):
                    marker = "DUALMIND_ANDROID_FIELD_QA_V1 refused".encode(encoding)
                    consent = CONSENT.decode("ascii").encode(encoding)
                    fixture = ENDPOINT + marker + SLUG + GRANT + consent
                    apk = self.make_apk(Path(work), [(BUNDLE, fixture)])
                    verify(apk, True, field=True)
                    for qa in (False, True):
                        with self.assertRaisesRegex(ValueError, "field QA entry mismatch"):
                            verify(apk, qa)
                    for missing in (marker, SLUG, GRANT, consent):
                        apk = self.make_apk(Path(work), [(BUNDLE, fixture.replace(missing, b""))])
                        with self.assertRaisesRegex(ValueError, "mismatch"):
                            verify(apk, True, field=True)
                    transport = b"DUALMIND_CI_EXPO_TRANSPORT_V1"
                    apk = self.make_apk(Path(work), [(BUNDLE, fixture + transport)])
                    with self.assertRaisesRegex(ValueError, "field QA entry mismatch"):
                        verify(apk, True, transport=True, field=True)
                    apk = self.make_apk(Path(work), [(BUNDLE, fixture)], dexes=[("classes.dex", DEX + TAG)])
                    with self.assertRaisesRegex(ValueError, "Native React observer mismatch"):
                        verify(apk, True, field=True)


    def test_consent_fixture_cannot_leak_into_ordinary_or_non_field_qa(self):
        with tempfile.TemporaryDirectory() as work:
            for marker in (CONSENT, CONSENT.decode("ascii").encode("utf-16le")):
                for qa in (False, True):
                    with self.subTest(qa=qa, marker=marker):
                        apk = self.make_apk(Path(work), [(BUNDLE, (ENDPOINT if qa else b"") + marker)])
                        with self.assertRaisesRegex(ValueError, "Consent preflight fixture mismatch"):
                            verify(apk, qa)
