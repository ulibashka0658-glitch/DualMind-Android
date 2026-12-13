"""Check that Android QA fixture code and synthetic data stay out of other APK profiles."""
import re
import sys
import zipfile

BUNDLE = "assets/index.android.bundle"
MARKER = b"http://127.0.0.1:18766/completed"
MARKERS = (MARKER, MARKER.decode("ascii").encode("utf-16le"))
MAX_BUNDLE = 128 * 1024 * 1024
MAX_DEX = 64 * 1024 * 1024
CATALOG_LITERALS = ("fixture:android-rsa", "dualmind.synthetic.grant")
OBSERVER_TAG = b"DualMindQaRn"
# An ASCII DEX string_data_item starts with the ULEB128 UTF-16 length and
# ends with a zero byte. The chosen tag is short enough for a single length byte.
OBSERVER = bytes([len(OBSERVER_TAG)]) + OBSERVER_TAG + b"\x00"


def verify_native_observer(archive, expected):
    dexes = [info for info in archive.infolist()
             if re.fullmatch(r"classes(?:[2-9]|[1-9][0-9]+)?\.dex", info.filename)]
    names = {info.filename for info in dexes}
    if ("classes.dex" not in names or len(names) != len(dexes) or len(names) > 32 or
            any(not 1 <= info.file_size <= MAX_DEX for info in dexes)):
        raise ValueError("Expected distinct bounded Android DEX files")
    found = False
    for info in dexes:
        with archive.open(info) as file:
            overlap = b""
            while chunk := file.read(64 * 1024):
                window = overlap + chunk
                if OBSERVER in window:
                    found = True
                    break
                overlap = window[-(len(OBSERVER) - 1):]
        if found:
            break
    if found != expected:
        raise ValueError(f"Native React observer mismatch: expected={int(expected)}, present={int(found)}")


def verify(apk, qa, transport=False, button=False, continuity=False, rsa_expo=False, field=False):
    with zipfile.ZipFile(apk) as archive:
        bundles = [info for info in archive.infolist() if info.filename == BUNDLE]
        if len(bundles) != 1 or not 1 <= bundles[0].file_size <= MAX_BUNDLE:
            raise ValueError("Expected one bounded Android JavaScript bundle")
        # Metro stores this ASCII literal in the string table of Hermes bytecode.
        bundle = archive.read(bundles[0])
        verify_native_observer(archive, rsa_expo)
    entry = "DUALMIND_CI_EXPO_TRANSPORT_V1"
    staged = any(entry.encode(encoding) in bundle for encoding in ("ascii", "utf-16le"))
    if staged != (transport and not rsa_expo) or (transport and not qa):
        raise ValueError(f"Isolated Expo transport entry mismatch: expected={int(transport)}, present={int(staged)}")
    button_entry = "DUALMIND_CI_EXPO_BUTTON_V1"
    button_staged = any(button_entry.encode(encoding) in bundle for encoding in ("ascii", "utf-16le"))
    if button_staged != button or (button and not transport):
        raise ValueError(f"Isolated Expo button entry mismatch: expected={int(button)}, present={int(button_staged)}")
    continuity_entry = "DUALMIND_CI_EXPO_CONTINUITY_V1"
    continuity_staged = any(continuity_entry.encode(encoding) in bundle for encoding in ("ascii", "utf-16le"))
    if continuity_staged != (continuity and not rsa_expo) or (continuity and (not transport or button)):
        raise ValueError(f"Isolated Expo continuity entry mismatch: expected={int(continuity)}, present={int(continuity_staged)}")
    rsa_entry = "DUALMIND_CI_ANDROID_RSA_EXPO_V1"
    rsa_staged = any(rsa_entry.encode(encoding) in bundle for encoding in ("ascii", "utf-16le"))
    if rsa_staged != rsa_expo or (rsa_expo and (not continuity or button or not transport or not qa)):
        raise ValueError(f"Isolated Expo RSA entry mismatch: expected={int(rsa_expo)}, present={int(rsa_staged)}")
    field_entry = "DUALMIND_ANDROID_FIELD_QA_V1 refused"
    field_staged = any(field_entry.encode(encoding) in bundle for encoding in ("ascii", "utf-16le"))
    if field_staged != field or (field and (not qa or transport or button or continuity or rsa_expo)):
        raise ValueError(f"Android field QA entry mismatch: expected={int(field)}, present={int(field_staged)}")
    for index, literal in enumerate(CATALOG_LITERALS, start=1):
        staged_literal = any(literal.encode(encoding) in bundle for encoding in ("ascii", "utf-16le"))
        if staged_literal != (rsa_expo or field):
            raise ValueError(f"Catalog fixture mismatch: marker={index}, expected={int(rsa_expo or field)}, present={int(staged_literal)}")
    consent_marker = "Offline consent preflight fixture mismatch"
    consent_staged = any(consent_marker.encode(encoding) in bundle for encoding in ("ascii", "utf-16le"))
    if consent_staged != (rsa_expo or field):
        raise ValueError(f"Consent preflight fixture mismatch: expected={int(rsa_expo or field)}, present={int(consent_staged)}")
    secure_store_marker = "Isolated SecureStore fixture mismatch"
    secure_store_staged = any(secure_store_marker.encode(encoding) in bundle for encoding in ("ascii", "utf-16le"))
    if secure_store_staged != rsa_expo:
        raise ValueError(f"SecureStore fixture mismatch: expected={int(rsa_expo)}, present={int(secure_store_staged)}")
    found = any(marker in bundle for marker in MARKERS)
    if found != (qa and not rsa_expo):
        raise ValueError(f"Local text fixture endpoint mismatch: QA={int(qa)}, present={int(found)}")


def main():
    if len(sys.argv) not in (3, 4, 5, 6, 7, 8) or any(flag not in ("0", "1") for flag in sys.argv[2:]):
        sys.exit("Usage: verify-apk-text-qa.py APK QA_0_OR_1 [TRANSPORT_0_OR_1 [BUTTON_0_OR_1 [CONTINUITY_0_OR_1 [RSA_EXPO_0_OR_1 [FIELD_0_OR_1]]]]]")
    qa = sys.argv[2] == "1"
    try:
        verify(sys.argv[1], qa, len(sys.argv) >= 4 and sys.argv[3] == "1",
               len(sys.argv) >= 5 and sys.argv[4] == "1", len(sys.argv) >= 6 and sys.argv[5] == "1",
               len(sys.argv) >= 7 and sys.argv[6] == "1", len(sys.argv) >= 8 and sys.argv[7] == "1")
    except (OSError, ValueError, zipfile.BadZipFile) as error:
        sys.exit(str(error))
    print(f"APK fixture isolation verified: QA={int(qa)}, RSA Expo={int(len(sys.argv) >= 7 and sys.argv[6] == '1')}; field={int(len(sys.argv) >= 8 and sys.argv[7] == '1')}")


if __name__ == "__main__":
    main()
