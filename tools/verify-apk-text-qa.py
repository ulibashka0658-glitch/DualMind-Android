"""Check that the Android-only text fixture endpoint is isolated in the APK bundle."""
import sys
import zipfile

BUNDLE = "assets/index.android.bundle"
MARKER = b"http://127.0.0.1:18766/completed"
MARKERS = (MARKER, MARKER.decode("ascii").encode("utf-16le"))
MAX_BUNDLE = 128 * 1024 * 1024


def verify(apk, qa):
    with zipfile.ZipFile(apk) as archive:
        bundles = [info for info in archive.infolist() if info.filename == BUNDLE]
        if len(bundles) != 1 or not 1 <= bundles[0].file_size <= MAX_BUNDLE:
            raise ValueError("Expected one bounded Android JavaScript bundle")
        # Metro stores this ASCII literal in the string table of Hermes bytecode.
        bundle = archive.read(bundles[0])
    found = any(marker in bundle for marker in MARKERS)
    if found != qa:
        raise ValueError(f"Local text fixture endpoint mismatch: QA={int(qa)}, present={int(found)}")


def main():
    if len(sys.argv) != 3 or sys.argv[2] not in ("0", "1"):
        sys.exit("Usage: verify-apk-text-qa.py APK QA_0_OR_1")
    qa = sys.argv[2] == "1"
    try:
        verify(sys.argv[1], qa)
    except (OSError, ValueError, zipfile.BadZipFile) as error:
        sys.exit(str(error))
    print(f"Text fixture endpoint verified: QA={int(qa)}")


if __name__ == "__main__":
    main()
