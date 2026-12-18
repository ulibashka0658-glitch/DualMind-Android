"""Offline differential GGUF checks against the dependency installed by Yarn."""
import json
from pathlib import Path
import struct
import subprocess
import tempfile
import unittest

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
PACKAGE = ROOT / "node_modules/llama.rn"
SRC = PACKAGE / "cpp"
GUARD = ROOT / "native/dualmind-download/GgufImportGuard.java"


def header(version, order="<"):
    return b"GGUF" + struct.pack(order + "IQQ", version, 0, 1)


def string(value):
    return struct.pack("<Q", len(value)) + value


METADATA = string(b"general.name") + struct.pack("<I", 8) + string(b"dualmind-test")


class ReaderTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        version = json.loads((PACKAGE / "package.json").read_text())["version"]
        if version != "0.12.6":
            raise RuntimeError(f"Review GGUF version support for llama.rn {version} before updating this check")
        cls.work = Path(cls.enterClassContext(tempfile.TemporaryDirectory()))
        flags = [f"-I{SRC}", f"-I{SRC / 'ggml-cpu'}", "-ffunction-sections",
                 "-fdata-sections", "-D_GNU_SOURCE", "-pthread"]
        for command in [
            ["gcc", *flags, "-std=c11", "-c", SRC / "ggml.c", SRC / "ggml-quants.c"],
            ["g++", *flags, "-std=c++17", "-Wl,--gc-sections", HERE / "probe.cpp",
             SRC / "gguf.cpp", SRC / "ggml-threading.cpp", "ggml.o", "ggml-quants.o", "-o", "probe"],
            ["javac", "--release", "11", "-d", cls.work, GUARD, HERE / "GuardProbe.java"],
        ]:
            subprocess.run(command, cwd=cls.work, check=True, timeout=60)

    def verify(self, name, data, guard, parsed):
        path = self.work / "fixture.gguf"
        path.write_bytes(data)
        jvm = subprocess.run(["java", "-cp", self.work, "com.danemadsen.maid.download.GuardProbe", path],
                             capture_output=True, text=True, timeout=10, check=True)
        self.assertEqual(jvm.stdout.strip(), guard, name)
        self.assertEqual(path.read_bytes(), data, name)
        native = subprocess.run([self.work / "probe", path], capture_output=True, timeout=10)
        self.assertEqual(native.returncode, 0 if parsed else 1, (name, native.stderr[:250]))
        self.assertEqual(path.read_bytes(), data, name)
        print(f"PASS {name}: guard={guard}, parser={'accepted' if parsed else 'rejected'}")

    def test_versions(self):
        for v in (0, 1, 2, 3, 4, 258):
            with self.subTest(version=v):
                supported = v in (2, 3)
                self.verify(f"v{v}", header(v) + METADATA,
                            "accepted" if supported else "Unsupported GGUF version", supported)
        for v in (2, 3):
            self.verify(f"swapped-v{v}", header(v, ">") + METADATA, "Unsupported GGUF version", False)

    def test_bad_marker(self):
        self.verify("marker", b"ZIP!" + header(3)[4:] + METADATA, "Invalid GGUF header", False)

    def test_truncated_header(self):
        for length in (4, 23):
            self.verify(f"prefix-{length}", header(3)[:length], "Incomplete GGUF header", False)

    def test_appended_full_body(self):
        # Android Expo legacy appends even if a Range request receives HTTP 200.
        complete = header(3) + METADATA
        self.verify("range-ignored", complete[:24] + complete, "accepted", False)

    def test_metadata_is_checked_by_reader(self):
        # The lightweight guard has no information about the length of the last string.
        self.verify("short-metadata", header(3) + METADATA[:-1], "accepted", False)


if __name__ == "__main__":
    unittest.main()
