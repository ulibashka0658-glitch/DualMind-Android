"""Prove a shipped QA APK cancels two requests on an isolated Android emulator."""
import os
import re
import subprocess
import sys
import tempfile
import time
import xml.etree.ElementTree as ET
from pathlib import Path

SERIAL = "emulator-5554"
QA = "com.danemadsen.maid.qa"
UUID = r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}"
DIAGNOSTICS = ("Diagnostics and connection", "Диагностика и подключение")
PROBE = ("Test model request cancellation", "Тест отмены запроса модели")
BOUNDS = re.compile(r"\[(\d+),(\d+)\]\[(\d+),(\d+)\]")


def adb(*args, timeout=15):
    return subprocess.check_output(["adb", "-s", SERIAL, *args], text=True, timeout=timeout)


def hierarchy():
    adb("shell", "uiautomator", "dump", "/sdcard/dualmind-ci.xml")
    return ET.fromstring(adb("exec-out", "cat", "/sdcard/dualmind-ci.xml"))


def point(tree, labels):
    parents = {child: parent for parent in tree.iter() for child in parent}
    for node in tree.iter("node"):
        text = node.get("text", "").strip()
        desc = node.get("content-desc", "").strip()
        if not any(text == label or desc == label or (labels == DIAGNOSTICS and desc.startswith(label + ",")) for label in labels):
            continue
        while node.get("package") == QA:
            if node.get("enabled") == "true" and node.get("clickable") == "true":
                bounds = BOUNDS.fullmatch(node.get("bounds", ""))
                if bounds:
                    x, y, x2, y2 = map(int, bounds.groups())
                    if x2 > x and y2 > y:
                        return ((x + x2) // 2, (y + y2) // 2)
                break
            if node not in parents:
                break
            node = parents[node]
    return None


def find(labels):
    dimensions = re.findall(r"(\d+)x(\d+)", adb("shell", "wm", "size"))
    if not dimensions:
        raise RuntimeError("Missing emulator viewport")
    width, height = map(int, dimensions[-1])
    for _ in range(12):
        tree = hierarchy()
        if not any(node.get("package") == QA for node in tree.iter("node")):
            time.sleep(1)
            continue
        found = point(tree, labels)
        if found:
            return found
        adb("shell", "input", "swipe", str(width // 2), str(height * 4 // 5),
            str(width // 2), str(height // 4), "300")
    raise RuntimeError("Expected QA control is not visible: " + labels[0])


def closed_session(log):
    matches = re.findall(rf"^({UUID}) (before-headers|after-chunk): (request|peer-closed)$", log, re.M)
    if len(matches) != 4 or len({row[0] for row in matches}) != 1 or "peer-close-not-observed" in log:
        return None
    if [(phase, event) for _, phase, event in matches] != [
        ("before-headers", "request"), ("before-headers", "peer-closed"),
        ("after-chunk", "request"), ("after-chunk", "peer-closed"),
    ]:
        return None
    return matches[0][0]


def check():
    if (os.getenv("GITHUB_ACTIONS") != "true" or os.getenv("RUNNER_ENVIRONMENT") != "github-hosted"
            or os.getenv("DUALMIND_ANDROID_QA") != "1" or os.getenv("GITHUB_REF") != "refs/heads/maid-base"
            or os.getenv("GITHUB_REPOSITORY") != "ulibashka0658-glitch/DualMind-Android"
            or adb("emu", "avd", "name").splitlines()[0] != "dualmind-ci-smoke"
            or adb("shell", "getprop", "ro.kernel.qemu").strip() != "1"):
        raise RuntimeError("Refusing to run outside the isolated QA emulator")
    adb("shell", "input", "tap", *map(str, find(DIAGNOSTICS)))
    position = find(PROBE)
    fixture = Path(__file__).parent / "local-dialogue" / "provider_loopback_probe.py"
    with tempfile.TemporaryFile() as output:
        server = subprocess.Popen([sys.executable, "-B", str(fixture)], stdout=output, stderr=output)

        def read():
            return os.pread(output.fileno(), 65536, 0).decode("utf-8", errors="replace")

        try:
            for _ in range(30):
                if "Ready for dev/QA" in read():
                    break
                if server.poll() is not None:
                    raise RuntimeError("QA localhost fixture failed to bind")
                time.sleep(0.1)
            else:
                raise RuntimeError("QA localhost fixture did not become ready")
            adb("shell", "input", "tap", *map(str, position))
            server.wait(timeout=25)
            log = read()
            session = closed_session(log)
            if server.returncode or not session:
                raise RuntimeError(f"Native provider socket closure was not confirmed. Fixture log:\n{log}")
            for _ in range(4):
                nodes = [n for n in hierarchy().iter("node") if n.get("package") == QA]
                texts = " ".join(n.get("text", "") for n in nodes)
                if session in texts and "first-chunk" in texts and "deadline" in texts:
                    print(log.strip())
                    print("PASS: native Android provider cancelled both sockets; UI and fixture session match")
                    return
            raise RuntimeError("No matching provider diagnostic result in Android app")
        finally:
            if server.poll() is None:
                server.terminate()
                server.wait(timeout=4)


if __name__ == "__main__":
    check()
