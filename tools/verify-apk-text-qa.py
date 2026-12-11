"""Check that the Android-only text fixture endpoint is isolated in the APK bundle."""
import sys
import zipfile

BUNDLE = "assets/index.android.bundle"
MARKER = b"http://127.0.0.1:18766/completed"
MARKERS = (MARKER, MARKER.decode("ascii").encode("utf-16le"))
MAX_BUNDLE = 128 * 1024 * 1024


def verify(apk, qa, transport=False, button=False, continuity=False, rsa_expo=False):
    with zipfile.ZipFile(apk) as archive:
        bundles = [info for info in archive.infolist() if info.filename == BUNDLE]
        if len(bundles) != 1 or not 1 <= bundles[0].file_size <= MAX_BUNDLE:
            raise ValueError("Expected one bounded Android JavaScript bundle")
        # Metro stores this ASCII literal in the string table of Hermes bytecode.
        bundle = archive.read(bundles[0])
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
    found = any(marker in bundle for marker in MARKERS)
    if found != (qa and not rsa_expo):
        raise ValueError(f"Local text fixture endpoint mismatch: QA={int(qa)}, present={int(found)}")


def main():
    if len(sys.argv) not in (3, 4, 5, 6, 7) or any(flag not in ("0", "1") for flag in sys.argv[2:]):
        sys.exit("Usage: verify-apk-text-qa.py APK QA_0_OR_1 [TRANSPORT_0_OR_1 [BUTTON_0_OR_1 [CONTINUITY_0_OR_1 [RSA_EXPO_0_OR_1]]]]")
    qa = sys.argv[2] == "1"
    try:
        verify(sys.argv[1], qa, len(sys.argv) >= 4 and sys.argv[3] == "1",
               len(sys.argv) >= 5 and sys.argv[4] == "1", len(sys.argv) >= 6 and sys.argv[5] == "1",
               len(sys.argv) == 7 and sys.argv[6] == "1")
    except (OSError, ValueError, zipfile.BadZipFile) as error:
        sys.exit(str(error))
    print(f"Text fixture endpoint verified: QA={int(qa)}")


if __name__ == "__main__":
    main()
