"""Run the isolated emulator launcher against fake SDK tools and ADB."""
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

LAUNCHER = Path(__file__).resolve().parents[1] / "android-qa-emulator.sh"
ADB = r"""#!/usr/bin/env python3
import os, sys
from pathlib import Path
args = sys.argv[1:]
if args == ["devices"]:
    print("List of devices attached")
    sys.exit(0)
assert args[:2] == ["-s", "emulator-5554"], args
args = args[2:]
with open("adb.calls", "a") as log:
    print(" ".join(args), file=log)
case = os.environ["TEST_CASE"]
if args == ["emu", "avd", "name"]:
    print("dualmind-ci-smoke")
elif args == ["shell", "getprop", "sys.boot_completed"] or args == ["shell", "getprop", "ro.kernel.qemu"]:
    print("1")
elif args == ["shell", "pm", "path", "android"]:
    if case == "delayed" and not Path("package.seen").exists():
        Path("package.seen").touch()
        sys.exit(1)
    if case == "not-ready":
        print("unexpected non-package output")
    elif case == "lost" and Path("install.seen").exists():
        sys.exit(1)
    else:
        print("package:/system/framework/framework-res.apk")
elif args[0] == "install":
    Path("install.seen").touch()
    if case == "lost":
        print("cmd: Can't find service: package")
        sys.exit(1)
elif args[0] == "logcat":
    print("12:00 am_crash : untrusted-message-not-for-output")
"""


class AndroidPackageReadinessTest(unittest.TestCase):
    def run_launcher(self, case):
        with tempfile.TemporaryDirectory() as work:
            root = Path(work)
            bin_path = root / "bin"
            bin_path.mkdir()
            sdk = root / "sdk"
            emulator = sdk / "emulator" / "emulator"
            emulator.parent.mkdir(parents=True)
            for path, content in (
                (bin_path / "adb", ADB),
                (bin_path / "sdkmanager", "#!/bin/bash\nexit 0\n"),
                (bin_path / "avdmanager", "#!/bin/bash\nread -r answer; [[ $answer == no ]]\n"),
                (bin_path / "python", "#!/bin/bash\nexit 0\n"),
                (emulator, "#!/bin/bash\nexec /bin/sleep 30\n"),
            ):
                path.write_text(content)
                path.chmod(0o755)
            script = root / "smoke.sh"
            source = LAUNCHER.read_text()
            if case == "not-ready":
                source = source.replace("package_budget=60", "package_budget=1")
            script.write_text(source)
            (root / "app-x86_64-release.apk").touch()
            env = dict(os.environ, GITHUB_ACTIONS="true", GITHUB_EVENT_NAME="push",
                       RUNNER_ENVIRONMENT="github-hosted", RUNNER_OS="Linux", GITHUB_REF="refs/heads/maid-base",
                       GITHUB_REPOSITORY="ulibashka0658-glitch/DualMind-Android", DUALMIND_ANDROID_QA="1",
                       DUALMIND_CI_EXPO_TRANSPORT="1", ANDROID_HOME=str(sdk), TEST_CASE=case,
                       PATH=str(bin_path) + os.pathsep + os.environ["PATH"])
            proc = subprocess.run(["bash", str(script), "./app-x86_64-release.apk", "--text-transport"],
                                  cwd=root, env=env, capture_output=True, text=True, timeout=15)
            return proc, (root / "adb.calls").read_text().splitlines()

    def test_waits_until_package_service_answers_before_one_install(self):
        proc, calls = self.run_launcher("delayed")
        self.assertEqual(proc.returncode, 0, proc.stderr)
        install = "install ./app-x86_64-release.apk"
        self.assertEqual(calls.count(install), 1)
        self.assertEqual(calls[:calls.index(install)].count("shell pm path android"), 2)
        self.assertLess(calls.index("shell getprop ro.kernel.qemu"), calls.index("shell pm path android"))

    def test_service_not_ready_does_not_install(self):
        proc, calls = self.run_launcher("not-ready")
        self.assertEqual(proc.returncode, 1)
        self.assertIn("APK was not installed", proc.stderr)
        self.assertFalse(any(call.startswith("install ") for call in calls))

    def test_service_lost_during_install_is_not_retried_and_only_event_tag_is_logged(self):
        proc, calls = self.run_launcher("lost")
        self.assertEqual(proc.returncode, 1)
        self.assertEqual(calls.count("install ./app-x86_64-release.apk"), 1)
        self.assertIn("unavailable after the failed install", proc.stderr)
        self.assertIn("am_crash", proc.stdout)
        self.assertNotIn("untrusted-message-not-for-output", proc.stdout)
