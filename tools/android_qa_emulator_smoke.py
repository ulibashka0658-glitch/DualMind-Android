"""Prove a shipped QA APK cancels two requests on an isolated Android emulator."""
import argparse
from contextlib import contextmanager
import os
import re
import subprocess
from uuid import uuid4
import sys
import tempfile
import time
import xml.etree.ElementTree as ET
from pathlib import Path

SERIAL = "emulator-5554"
PHONE = False
PHONE_TRANSPORT = re.compile(r"198\.18\.0\.1:[0-9]+")
QA = "com.danemadsen.maid.qa"
UUID = r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}"
DIAGNOSTICS = ("Diagnostics and connection", "Диагностика и подключение")
PROBE = ("Test model request cancellation", "Тест отмены запроса модели")
TEXT_PROBE = ("Local text check", "Локальный текстовый тест")
FIELD_PROBE = ("Two turns offline", "Две реплики без сети")
FIELD_RECEIVED = ("Two synthetic turns carried context. No network or account was used.",
                  "Две тестовые реплики передали контекст. Сеть и аккаунт не использовались.")
FIELD_FAILED = ("The offline check failed.", "Офлайн-проверка не прошла.")
QA_CONTROL_IDS = {DIAGNOSTICS: "dualmind-diagnostics-toggle", TEXT_PROBE: "dualmind-local-text-check",
                  FIELD_PROBE: "dualmind-field-two-turns"}
TEXT_RECEIVED = ("Synthetic response received. No sign-in attempted.",
                 "Тестовый ответ принят. Вход не выполнялся.")
TEXT_FAILED = ("Check failed. Verify the local fixture.", "Проверка не выполнена. Проверьте локальный стенд.")
BOUNDS = re.compile(r"\[(\d+),(\d+)\]\[(\d+),(\d+)\]")


def adb(*args, timeout=15):
    return subprocess.check_output(["adb", "-s", SERIAL, *args], text=True, timeout=timeout)


class PhoneUnavailable(RuntimeError):
    pass


def phone_state(power, windows, *, check_idle):
    if not re.search(r"^\s*mWakefulness=Awake\s*$", power, re.M):
        return "screen-not-awake"
    # On a physical phone, ambiguous display focus never authorizes input.
    rows = re.findall(r"^[ \t]*mCurrentFocus[ \t]*=[^\r\n]*", windows, re.M)
    if len(rows) != 1:
        return "qa-not-focused"
    focus = re.fullmatch(r"[ \t]*mCurrentFocus[ \t]*=Window\{[^\r\n]*?[ \t]u0[ \t]+([^\s}]+)\}[ \t]*", rows[0])
    if not focus or focus[1] not in (f"{QA}/.MainActivity", f"{QA}/{QA}.MainActivity"):
        return "qa-not-focused"
    if check_idle:
        idle = re.search(r"mLastInteractivePowerHintTime=.*?\(([0-9]+) ms ago\)", power)
        if not idle or int(idle.group(1)) < 600_000:
            return "recent-or-unknown-interaction"
    return "ready"


def require_phone_screen(*, check_idle=False):
    power = adb("shell", "dumpsys", "power")
    if not re.search(r"^\s*mWakefulness=Awake\s*$", power, re.M):
        raise PhoneUnavailable("screen-not-awake")
    status = phone_state(power, adb("shell", "dumpsys", "window", "displays"), check_idle=check_idle)
    if status != "ready":
        raise PhoneUnavailable(status)


def select_phone_transport(listing):
    # Report the reason without exposing serials or changing the ADB connection.
    rows = [parts for line in listing.splitlines() if len(parts := line.split()) >= 2
            and PHONE_TRANSPORT.fullmatch(parts[0])]
    if not rows:
        raise PhoneUnavailable("expected-adb-transport-not-listed")
    candidates = [parts[0] for parts in rows if parts[1] == "device"]
    if not candidates:
        raise PhoneUnavailable("expected-adb-transport-not-authorized-or-offline")
    if len(candidates) != 1:
        raise PhoneUnavailable("exact-authorized-ADB-transport-not-unique")
    return candidates[0]


def select_phone(version):
    global SERIAL, PHONE
    if os.getenv("GITHUB_ACTIONS") == "true" or not str(Path.home()).startswith("/data/data/com.termux/"):
        raise PhoneUnavailable("not-the-authorized-Termux-environment")
    listing = subprocess.check_output(["adb", "devices"], text=True, timeout=8)
    SERIAL = select_phone_transport(listing)
    boot = Path("/proc/sys/kernel/random/boot_id").read_text().strip()
    if not re.fullmatch(UUID, boot) or adb("shell", "cat", "/proc/sys/kernel/random/boot_id").strip() != boot:
        raise PhoneUnavailable("boot-identity-mismatch")
    if adb("shell", "am", "get-current-user").strip() != "0":
        raise PhoneUnavailable("owner-profile-not-active")
    package = adb("shell", "dumpsys", "package", QA)
    if not re.search(rf"^\s*versionCode={version}(?:\s|$)", package, re.M):
        raise PhoneUnavailable("QA-version-mismatch")
    require_phone_screen(check_idle=True)
    PHONE = True


def input_event(*args):
    if PHONE:
        require_phone_screen()
    adb("shell", "input", *args)


def hierarchy(*, dump_timeout=15):
    if PHONE:
        require_phone_screen()
    path = f"/data/local/tmp/dualmind-qa-{os.getpid()}-{uuid4().hex}.xml"
    try:
        adb("shell", "uiautomator", "dump", path, timeout=dump_timeout)
        if PHONE:
            require_phone_screen()
        return ET.fromstring(adb("exec-out", "cat", path))
    finally:
        try:
            adb("shell", "rm", "-f", path, timeout=4)
        except (subprocess.TimeoutExpired, subprocess.CalledProcessError) as error:
            print(f"QA hierarchy cleanup failed: {type(error).__name__}", file=sys.stderr)


def wait_for_software_qa_window(*, timeout=45):
    # am start -W can time out while the app is still opening under TCG.
    # A launcher or system window is not permission to start driving the UI.
    deadline = time.monotonic() + timeout
    status = "unknown"
    while (remaining := deadline - time.monotonic()) > 0:
        try:
            windows = adb("shell", "dumpsys", "window", "displays", timeout=min(remaining, 6))
        except (subprocess.TimeoutExpired, subprocess.CalledProcessError):
            status = "window-focus-unavailable"
        else:
            focus = re.search(r"^\s*mCurrentFocus=Window\{[^\n]*?\su0\s+([^/\s}]+)/", windows, re.M)
            if focus and focus.group(1) == QA:
                print("QA window is focused; reading initial hierarchy", flush=True)
                return
            status = "other-window-focused" if focus else "no-focused-app-window"
        time.sleep(min(2, max(0, deadline - time.monotonic())))
    raise RuntimeError(f"QA app did not reach foreground on software emulator ({status})")


def first_software_hierarchy():
    # A cold start on TCG may starve UiAutomator even after am start -W.
    # Retry only this read, never a tap or an HTTP request.
    for attempt in range(1, 3):
        try:
            return hierarchy(dump_timeout=30)
        except subprocess.TimeoutExpired as error:
            if "uiautomator" not in error.cmd:
                raise
            if attempt == 2:
                raise RuntimeError("Initial QA hierarchy timed out twice on the software emulator") from error
            print("Initial QA hierarchy timed out; retrying once before any tap", flush=True)
            time.sleep(2)


def point(tree, labels):
    parents = {child: parent for parent in tree.iter() for child in parent}
    control_id = QA_CONTROL_IDS.get(labels)
    nodes = list(tree.iter("node"))
    identified = [node for node in nodes if control_id and node.get("package") == QA
                  and node.get("resource-id") in (control_id, f"{QA}:id/{control_id}")]
    if len(identified) > 1:
        return None
    if labels == FIELD_PROBE and not identified:
        return None
    for node in identified or nodes:
        text = node.get("text", "").strip()
        desc = node.get("content-desc", "").strip()
        if not identified and not any(text == label or desc == label
                                      or (labels == DIAGNOSTICS and desc.startswith(label + ",")) for label in labels):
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


def find(labels, *, software_cold_start=False, startup_timeout=45):
    dimensions = re.findall(r"(\d+)x(\d+)", adb("shell", "wm", "size"))
    if not dimensions:
        raise RuntimeError("Missing emulator viewport")
    width, height = map(int, dimensions[-1])
    if software_cold_start:
        if startup_timeout == 45:
            wait_for_software_qa_window()
        else:
            wait_for_software_qa_window(timeout=startup_timeout)
    for attempt in range(12):
        if software_cold_start and attempt == 0:
            tree = first_software_hierarchy()
        elif software_cold_start and attempt == 1:
            tree = hierarchy(dump_timeout=30)
        else:
            tree = hierarchy()
        if not any(node.get("package") == QA for node in tree.iter("node")):
            time.sleep(1)
            continue
        found = point(tree, labels)
        if found:
            return found
        input_event("swipe", str(width // 2), str(height * 4 // 5),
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


def installed_qa_base_apk():
    packages = adb("shell", "pm", "path", QA, timeout=15).strip().splitlines()
    if len(packages) != 1 or not re.fullmatch(
        r"package:/data/app/(?:~~[A-Za-z0-9_=-]+/)?com\.danemadsen\.maid\.qa-[A-Za-z0-9_=-]+/base\.apk", packages[0]
    ):
        raise RuntimeError("Expected one known QA base APK path for the native RSA test")
    return packages[0].removeprefix("package:")


def check_android_rsa_runtime():
    """Run the packaged Java fixture in ART, without launching the app or React."""
    apk_path = installed_qa_base_apk()
    stdout = adb("shell", "CLASSPATH=" + apk_path, "/system/bin/app_process", "/system/bin",
                 "org.dualmind.loopbackqa.ChatGptPlanRsaVerifierSmoke", timeout=60)
    if stdout.strip() != "DUALMIND_CI_RSA_ART_V1 accepted-and-rejected":
        raise RuntimeError("Android runtime did not confirm both native RSA fixture outcomes")
    print("PASS: Android ART verified the signed RSA fixture and rejected changed data without Expo", flush=True)


def check_android_gguf_guard_runtime():
    """Run the production guard against synthetic bytes on the disposable emulator."""
    if PHONE or SERIAL != "emulator-5554":
        raise RuntimeError("Model import ART fixture requires the isolated emulator")
    apk_path = installed_qa_base_apk()
    stdout = adb("shell", "CLASSPATH=" + apk_path, "/system/bin/app_process", "/system/bin",
                 "com.danemadsen.maid.download.GgufImportGuardSmoke", "/data/local/tmp", timeout=60)
    if stdout.strip() != "PASS: model import guard checks length and GGUF header without modifying files":
        raise RuntimeError("Android ART did not confirm the GGUF guard fixture outcomes")
    print("PASS: Android ART checked valid and malformed synthetic GGUF headers", flush=True)


EXPO_RSA_PHASES = ["entry", "registered", "render", "effect", "dispatch", "guarded", "bridge-loaded",
                   "verified", "catalog-continuity-verified", "oauth-cancel-verified",
                   "consent-preflight-verified", "secure-store-verified"]


def expo_rsa_phases(log, pid):
    prefix = rf"^[ID]/ReactNativeJS\(\s*{re.escape(pid)}\):[ \t]*DUALMIND_CI_ANDROID_RSA_EXPO_V1 "
    labels = "|".join(EXPO_RSA_PHASES + ["refused", "failed"])
    return re.findall(prefix + rf"({labels})[ \t]*$", log, re.M)


def expo_app_tabs_capability(log, pid):
    prefix = rf"^[ID]/ReactNativeJS\(\s*{re.escape(pid)}\):[ \t]*DUALMIND_CI_ANDROID_TABS_V1 "
    matches = re.findall(prefix + r"(candidate-present|no-candidate|inconclusive)[ \t]*$", log, re.M)
    return matches[0] if len(matches) == 1 else None


def expo_rsa_activity_state(pid):
    """Report only allowlisted lifecycle stages for the exact QA PID and Activity."""
    if not pid:
        return "no-qa-process"
    # Android API 35 EventLogTags lists token, Activity class, reason and duration.
    try:
        log = adb("logcat", "-d", "-b", "events", "--pid", pid, "-v", "brief",
                  "-s", "wm_on_create_called:I", "wm_on_resume_called:I", timeout=5)
    except (subprocess.CalledProcessError, subprocess.TimeoutExpired):
        return "activity-events-unavailable"
    prefix = rf"^I/(wm_on_create_called|wm_on_resume_called)\s*\(\s*{re.escape(pid)}\s*\):[ \t]*"
    component = rf"(?:{re.escape(QA)}\.MainActivity|{re.escape(QA)}/(?:{re.escape(QA)})?\.MainActivity)"
    events = re.findall(prefix + rf"\[-?\d+,{component},[^\r\n\]]*\][ \t]*$", log, re.M)
    return {
        (False, False): "no-qa-activity-event",
        (True, False): "activity-created",
        (False, True): "activity-resumed-without-create-event",
        (True, True): "activity-created-and-resumed",
    }["wm_on_create_called" in events, "wm_on_resume_called" in events]


NATIVE_RSA_PHASES = ["listener-installed", "bundle-start", "bundle-end"]


def native_rsa_markers(log, pid):
    prefix = rf"^I/DualMindQaRn\s*\(\s*{re.escape(pid)}\s*\):[ \t]*"
    names = "|".join(NATIVE_RSA_PHASES)
    return re.findall(prefix + rf"({names})[ \t]*$", log, re.M)[-12:]


class ExpoRsaStartBudget:
    """Give late, new startup milestones bounded time on the software runner."""

    def __init__(self, start, software):
        self.start = start
        self.software = software
        self.deadline = start + 85
        self.hard_deadline = start + (145 if software else 85)
        self.seen = set()

    def observe(self, now, native, js):
        for phases, expected, label in ((native, NATIVE_RSA_PHASES, "native"), (js, EXPO_RSA_PHASES, "JS")):
            if phases != expected[:len(phases)]:
                continue
            for phase in phases:
                marker = (label, phase)
                if marker in self.seen:
                    continue
                self.seen.add(marker)
                print(f"Expo RSA t+{now - self.start:.1f}s {label}: {phase}", flush=True)
                if phase != "listener-installed":
                    # TCG can reach the bundle loader well before JS can log.
                    # Give that one verified transition more time, within the same hard cap.
                    grace = 65 if self.software and (label, phase) == ("native", "bundle-start") else 35
                    self.deadline = max(self.deadline, min(self.hard_deadline, now + grace))


def expo_rsa_bundle_phases(pid):
    if not pid:
        return "no-qa-process"
    try:
        log = adb("logcat", "-d", "--pid", pid, "-v", "brief", "-s", "DualMindQaRn:I", timeout=5)
    except (subprocess.CalledProcessError, subprocess.TimeoutExpired):
        return "bundle-log-unavailable"
    return native_rsa_markers(log, pid)


def log_expo_rsa_startup(pid):
    print(f"Expo RSA native React phases: {expo_rsa_bundle_phases(pid)}", flush=True)
    print(f"Expo RSA lifecycle: {expo_rsa_activity_state(pid)}", flush=True)


def check_expo_rsa_runtime():
    """Collect ordered startup evidence and verify RSA without a network fixture."""
    start = adb("shell", "am", "start", "-n", f"{QA}/.MainActivity")
    state = transport_start_state(start)
    if state != "intent-issued":
        raise RuntimeError(f"Isolated Expo RSA launch not confirmed: {state}")
    expected = EXPO_RSA_PHASES
    budget = ExpoRsaStartBudget(time.monotonic(), os.getenv("DUALMIND_QA_SOFTWARE_EMULATOR") == "1")
    phases = []
    last_pid = None
    while (remaining := budget.deadline - time.monotonic()) > 0:
        try:
            pid = adb("shell", "pidof", QA, timeout=min(remaining, 6)).strip()
            if re.fullmatch(r"[1-9][0-9]*", pid):
                if last_pid != pid:
                    phases = []
                    last_pid = pid
                log = adb("logcat", "-d", "--pid", pid, "-v", "brief", "-s", "ReactNativeJS:I", "DualMindQaRn:I",
                          timeout=min(6, max(0.1, budget.deadline - time.monotonic())))
                phases = expo_rsa_phases(log, pid)
                budget.observe(time.monotonic(), native_rsa_markers(log, pid), phases)
                if phases == expected:
                    capability = expo_app_tabs_capability(log, pid)
                    if capability is None:
                        raise RuntimeError("Missing or repeated isolated Expo app Custom Tabs marker")
                    print(f"Android Custom Tabs capability (Expo app HTTPS): {capability}", flush=True)
                    log_expo_rsa_startup(pid)
                    print("PASS: isolated Expo RSA and two authorized offline turns preserved synthetic context", flush=True)
                    print("PASS: isolated Expo OAuth cancellation released a stalled offline token reader", flush=True)
                    print("PASS: isolated Expo consent preflight refused automatic and stale attempts", flush=True)
                    print("PASS: isolated Expo SecureStore persisted and removed a synthetic installation ID", flush=True)
                    return
                if phases != expected[:len(phases)]:
                    log_expo_rsa_startup(pid)
                    raise RuntimeError(f"Unexpected isolated Expo RSA phases: {phases}")
        except (subprocess.CalledProcessError, subprocess.TimeoutExpired):
            pass
        time.sleep(1)
    print(f"Expo RSA native React phases: {expo_rsa_bundle_phases(last_pid)}", flush=True)
    raise RuntimeError(f"Isolated Expo RSA did not finish: phases={phases}, "
                       f"activity={expo_rsa_activity_state(last_pid)}, crash={transport_crash_state()}")


def check_emulator(*, text_turn=False, text_transport=False, field_qa=False):
    if (os.getenv("GITHUB_ACTIONS") != "true" or os.getenv("RUNNER_ENVIRONMENT") != "github-hosted"
            or os.getenv("DUALMIND_ANDROID_QA") != "1" or os.getenv("GITHUB_REF") != "refs/heads/maid-base"
            or os.getenv("GITHUB_REPOSITORY") != "ulibashka0658-glitch/DualMind-Android"
            or adb("emu", "avd", "name").splitlines()[0] != "dualmind-ci-smoke"
            or adb("shell", "getprop", "ro.kernel.qemu").strip() != "1"):
        raise RuntimeError("Refusing to run outside the isolated QA emulator")
    field_flag = os.getenv("DUALMIND_ANDROID_FIELD_QA", "0")
    if (field_flag != str(int(field_qa)) or field_qa and
            (text_turn or text_transport or os.getenv("GITHUB_EVENT_NAME") != "push")):
        raise RuntimeError("Field QA requires its exclusive push profile")
    if text_transport != (os.getenv("DUALMIND_CI_EXPO_TRANSPORT") == "1"):
        raise RuntimeError("Expo transport mode does not match the isolated build")
    manual_button = os.getenv("DUALMIND_CI_EXPO_BUTTON", "0")
    if manual_button not in {"0", "1"} or (manual_button == "1" and not text_transport):
        raise RuntimeError("Expo button mode requires the isolated transport build")
    continuity = os.getenv("DUALMIND_CI_EXPO_CONTINUITY", "0")
    if continuity not in {"0", "1"} or (continuity == "1" and (not text_transport or manual_button == "1")):
        raise RuntimeError("Expo continuity mode requires the isolated automatic transport build")
    rsa_native = os.getenv("DUALMIND_CI_ANDROID_RSA", "0")
    if rsa_native not in {"0", "1"} or (rsa_native == "1" and (not text_transport or continuity != "1")):
        raise RuntimeError("Android RSA mode requires the isolated automatic transport build")
    rsa_expo = os.getenv("DUALMIND_CI_ANDROID_RSA_EXPO", "0")
    if rsa_expo not in {"0", "1"} or (rsa_expo == "1" and (not text_transport or continuity != "1" or rsa_native == "1")):
        raise RuntimeError("Expo RSA mode requires the isolated automatic Expo build")
    if text_transport:
        if os.getenv("GITHUB_EVENT_NAME") != "push":
            raise RuntimeError("Isolated Expo transport requires a push build")
        if rsa_native == "1":
            check_android_rsa_runtime()
            check_android_gguf_guard_runtime()
        elif rsa_expo == "1":
            check_expo_rsa_runtime()
        elif continuity == "1":
            check_text_transport(continuity=True)
        elif manual_button == "1":
            check_text_transport(manual_button=True)
            check_text_transport_background(manual_button=True)
        else:
            check_text_transport()
            check_text_transport_background()
    elif field_qa:
        check_field_qa(software_emulator=os.getenv("DUALMIND_QA_SOFTWARE_EMULATOR") == "1")
    elif text_turn:
        check_text_turn(software_emulator=os.getenv("DUALMIND_QA_SOFTWARE_EMULATOR") == "1")
    else:
        check_provider()


def check_provider():
    input_event("tap", *map(str, find(DIAGNOSTICS)))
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
            input_event("tap", *map(str, position))
            try:
                server.wait(timeout=25)
            except subprocess.TimeoutExpired as error:
                raise RuntimeError(f"Native provider probe timed out. Fixture log:\n{read()}") from error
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



@contextmanager
def text_fixture(*, hold_open=False, ci_ready=False, continuity=False):
    fixture = Path(__file__).parent / "local-dialogue" / "chatgpt_plan_expo_probe.py"
    if continuity and (hold_open or not ci_ready):
        raise ValueError("Continuity requires readiness and two completed turns")
    flag = ("--ci-continuity" if continuity else "--ci-held" if hold_open and ci_ready
            else "--hold-open" if hold_open else "--ci-ready" if ci_ready else None)
    flags = [flag] if flag else []
    args = [sys.executable, "-B", str(fixture), *flags]
    with tempfile.TemporaryFile() as output:
        server = subprocess.Popen(args, stdout=output, stderr=output)

        def read():
            return os.pread(output.fileno(), 8192, 0).decode("utf-8", errors="replace")

        try:
            for _ in range(40):
                if server.poll() is not None:
                    raise RuntimeError("Text fixture exited before starting")
                if "Local text QA ready;" in read():
                    break
                time.sleep(0.1)
            else:
                raise RuntimeError("Text fixture did not become ready")
            yield read
        finally:
            if server.poll() is None:
                server.terminate()
                try:
                    server.wait(timeout=3)
                except subprocess.TimeoutExpired:
                    server.kill()
                    server.wait(timeout=3)


def wait_fixture_line(read, event, timeout):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        lines = read().splitlines()
        if event in lines:
            return
        if "local-text: peer-close-not-observed" in lines:
            break
        time.sleep(0.05)
    raise RuntimeError(f"No {event!r} in local fixture log:\n{read()}")


TRANSPORT_TAG = "DUALMIND_CI_EXPO_TRANSPORT_V1"


def transport_markers(log):
    return re.findall(rf"^[ID]/ReactNativeJS\(\s*\d+\):\s*{TRANSPORT_TAG} "
                      r"(started|completed|failed|guard-refused|background-cancel)\s*$", log, re.M)


def transport_start_state(output):
    if re.search(r"^\s*(?:Error|Exception|Failure|SecurityException)\b", output, re.I | re.M):
        return "intent-error"
    return "intent-issued" if re.search(r"^Starting: Intent\b", output, re.M) else "intent-unconfirmed"


def transport_crash_state():
    try:
        log = adb("logcat", "-d", "-b", "crash", "-t", "90", timeout=4)
    except (subprocess.CalledProcessError, subprocess.TimeoutExpired):
        return "crash-buffer-unavailable"
    hit = re.search(rf"\bProcess: {re.escape(QA)}, PID: [1-9][0-9]*\b", log)
    return "qa-crash-observed" if hit else "no-qa-crash-marker"


def transport_fixture_counts(log):
    lines = log.splitlines()
    return tuple(lines.count(f"local-text: {event}") for event in
                 ("ci-ready", "request-seen", "request-refused", "completed-frame-sent"))


BUTTON_TAG = "DUALMIND_CI_EXPO_BUTTON_V1"


def button_markers(log):
    return re.findall(rf"^[ID]/ReactNativeJS\(\s*\d+\):\s*{BUTTON_TAG} "
                      r"(mounted|pressed)\s*$", log, re.M)


def isolated_button_point(tree):
    control_id = QA_CONTROL_IDS[TEXT_PROBE]
    matches = [node for node in tree.iter("node") if node.get("package") == QA
               and node.get("resource-id") in (control_id, f"{QA}:id/{control_id}")]
    if len(matches) != 1:
        return None
    node, = matches
    if node.get("enabled") != "true" or node.get("clickable") != "true":
        return None
    bounds = BOUNDS.fullmatch(node.get("bounds", ""))
    if bounds:
        x, y, x2, y2 = map(int, bounds.groups())
        if x2 > x and y2 > y:
            return ((x + x2) // 2, (y + y2) // 2)
    return None


def press_isolated_button(read):
    wait_for_software_qa_window()
    point = isolated_button_point(first_software_hierarchy())
    if not point:
        raise RuntimeError("Expected one enabled, clickable QA button with the exact ID")
    pid = adb("shell", "pidof", QA, timeout=4).strip()
    if not re.fullmatch(r"[1-9][0-9]*", pid):
        raise RuntimeError("No QA process for the isolated button")
    log = adb("logcat", "-d", "--pid", pid, "-v", "brief", "-s", "ReactNativeJS:I", timeout=6)
    if button_markers(log) != ["mounted"] or transport_markers(log):
        raise RuntimeError("Isolated button did not mount idle in the QA process")
    if any(line.startswith("local-text: ") for line in read().splitlines()):
        raise RuntimeError("Local fixture was contacted before the tap")
    input_event("tap", *map(str, point))
    return pid


def continuity_fixture_complete(log):
    return [line for line in log.splitlines() if line.startswith("local-text: ")] == [
        "local-text: ci-ready",
        "local-text: request-seen", "local-text: turn-1-accepted", "local-text: completed-frame-sent",
        "local-text: request-seen", "local-text: turn-2-accepted", "local-text: completed-frame-sent",
    ]


def check_text_transport(*, manual_button=False, continuity=False):
    fixture = text_fixture(ci_ready=True, continuity=True) if continuity else text_fixture(ci_ready=True)
    with fixture as read:
        try:
            output = adb("shell", "am", "start", "-n", f"{QA}/.MainActivity")
            start = transport_start_state(output)
        except subprocess.CalledProcessError:
            start = "intent-error"
        except subprocess.TimeoutExpired:
            start = "intent-command-timeout"
        print(f"Android Expo transport startup: {start}", flush=True)
        if start == "intent-error":
            raise RuntimeError("Android Activity Manager rejected the Expo smoke intent")
        if manual_button and start != "intent-issued":
            raise RuntimeError("Android did not confirm the isolated button launch")
        button_pid = press_isolated_button(read) if manual_button else None
        deadline = time.monotonic() + 85
        last = []
        process_seen = False
        log_reads = 0
        while (remaining := deadline - time.monotonic()) > 0:
            try:
                pid = adb("shell", "pidof", QA, timeout=min(remaining, 6)).strip()
                last = []
                if manual_button and pid != button_pid:
                    raise RuntimeError("Isolated button process changed after the tap")
                if re.fullmatch(r"[1-9][0-9]*", pid):
                    process_seen = True
                    log = adb("logcat", "-d", "--pid", pid, "-v", "brief", "-s", "ReactNativeJS:I",
                              timeout=min(6, max(0.1, deadline - time.monotonic())))
                    log_reads += 1
                    last = transport_markers(log)
            except (subprocess.CalledProcessError, subprocess.TimeoutExpired):
                time.sleep(1)
                continue
            if "guard-refused" in last or "failed" in last:
                raise RuntimeError(f"Android Expo transport did not complete: {last}")
            fixture_log = read()
            ready, seen, refused, frames = transport_fixture_counts(fixture_log)
            fixture_ok = (continuity_fixture_complete(fixture_log) if continuity else
                          (ready, seen, refused, frames) == (1, 1, 0, 1))
            if last == ["started", "completed"] and fixture_ok:
                if continuity:
                    mode = re.findall(r"^[ID]/ReactNativeJS\(\s*\d+\):\s*DUALMIND_CI_EXPO_CONTINUITY_V1\s*$",
                                      log, re.M)
                    if len(mode) != 1:
                        raise RuntimeError("No matching isolated Expo continuity entry in the QA process")
                    rsa = re.findall(r"^[ID]/ReactNativeJS\(\s*\d+\):\s*DUALMIND_CI_ANDROID_RSA_V1 verified\s*$",
                                     log, re.M)
                    if len(rsa) != 1:
                        raise RuntimeError("No matching isolated Android RSA result in the QA process")
                    print("PASS: Android native RSA bridge accepted the signed fixture and refused changed data", flush=True)
                    print("PASS: isolated Android Expo client carried the first synthetic reply into the second turn", flush=True)
                    return
                if manual_button and button_markers(log) != ["mounted", "pressed"]:
                    raise RuntimeError("No matching isolated button press in the QA process")
                prefix = "after a QA button tap: " if manual_button else ""
                print(f"PASS: {prefix}isolated Android Expo client verified the reply from the local fixture", flush=True)
                return
            time.sleep(1)
        ready, seen, refused, frames = transport_fixture_counts(read())
        status = transport_crash_state()
        raise RuntimeError(f"No matching Expo transport result: app={last}; process_seen={process_seen}; "
                           f"log_reads={log_reads}; crash={status}; fixture ready={ready}; fixture requests={seen}; "
                           f"fixture refused={refused}; fixture frames={frames}")


def check_text_transport_background(*, manual_button=False):
    # The completion phase already passed on this isolated emulator. Start a
    # fresh instance of the same installed QA app; this is never a phone path.
    adb("shell", "am", "force-stop", QA)
    with text_fixture(hold_open=True, ci_ready=True) as read:
        output = adb("shell", "am", "start", "-n", f"{QA}/.MainActivity")
        if manual_button and transport_start_state(output) != "intent-issued":
            raise RuntimeError("Android did not confirm the held isolated button launch")
        button_pid = press_isolated_button(read) if manual_button else None
        wait_fixture_line(read, "local-text: first-chunk", 75)
        pid = adb("shell", "pidof", QA, timeout=4).strip()
        if manual_button and pid != button_pid:
            raise RuntimeError("Isolated button process changed before Home")
        if not re.fullmatch(r"[1-9][0-9]*", pid):
            raise RuntimeError("No QA process for the held Expo stream")
        before_home = [line for line in read().splitlines() if line.startswith("local-text: ")]
        if before_home != ["local-text: ci-ready", "local-text: first-chunk"]:
            raise RuntimeError("Held Expo stream was not open before Home")
        adb("shell", "input", "keyevent", "KEYCODE_HOME", timeout=5)
        wait_fixture_line(read, "local-text: peer-closed", 13)
        events = [line for line in read().splitlines() if line.startswith("local-text: ")]
        if events != ["local-text: ci-ready", "local-text: first-chunk", "local-text: peer-closed"]:
            raise RuntimeError("Unexpected held Expo fixture result")
        log = adb("logcat", "-d", "--pid", pid, "-v", "brief", "-s", "ReactNativeJS:I", timeout=6)
        if transport_markers(log) != ["started", "background-cancel"]:
            raise RuntimeError("QA did not confirm AppState cancellation in the same process")
        if manual_button and button_markers(log) != ["mounted", "pressed"]:
            raise RuntimeError("No matching isolated button press for the held socket")
    prefix = "after a QA button tap: " if manual_button else ""
    print(f"PASS: {prefix}isolated Android Expo client closed a held socket on background", flush=True)


def field_result(tree):
    texts = {node.get("text", "").strip() for node in tree.iter("node") if node.get("package") == QA}
    if texts.intersection(FIELD_FAILED):
        return "failed"
    if texts.intersection(FIELD_PROBE) and texts.intersection(FIELD_RECEIVED):
        return "passed"
    return "pending"


def field_input_focus(dump):
    # InputDispatcher's FocusedWindows section is independent of Activity resume.
    # This evidence is diagnostic only; it cannot authorize a tap.
    display_ids = re.findall(r"^ *FocusedDisplayId: ([0-9]+) *$", dump, re.M)
    if len(display_ids) != 1:
        return "unrecognized"
    if display_ids[0] != "0":
        return "non-default-display"
    blocks = list(re.finditer(r"^( *)FocusedWindows:( *<none>)? *$", dump, re.M))
    if len(blocks) != 1:
        return "unrecognized"
    block = blocks[0]
    if block[2]:
        return "no-input-window"
    names = []
    for line in dump[block.end():].splitlines():
        if not line.strip():
            continue
        if not line.startswith(block[1] + " "):
            break
        match = re.fullmatch(r" +displayId=([0-9]+), name='([^']+)' *", line)
        if not match:
            return "unrecognized"
        if match[1] == "0":
            names.append(match[2])
    if len(names) != 1:
        return "no-default-input-window" if not names else "unrecognized"
    if names[0] in (f"{QA}/.MainActivity", f"{QA}/{QA}.MainActivity"):
        return "qa-main-window"
    return "other-input-window"


def require_field_window_for_tap():
    # The previous UI hierarchy may become stale while the emulator is slow.
    windows = adb("shell", "dumpsys", "window", "displays", timeout=5)
    targets = re.findall(r"^[ \t]*mCurrentFocus=Window\{[^\n]*?[ \t]u0[ \t]+([^\s}]+)\}[ \t]*$", windows, re.M)
    if targets not in ([f"{QA}/.MainActivity"], [f"{QA}/{QA}.MainActivity"]):
        raise RuntimeError("QA MainActivity no longer owns window focus; no field tap sent")


def field_startup_diagnostics():
    # Report classifications only. Do not copy raw logcat, window or power output.
    pid = ""
    process = "process-unavailable"
    try:
        candidate = adb("shell", "pidof", QA, timeout=5).strip()
    except (subprocess.CalledProcessError, subprocess.TimeoutExpired) as error:
        if isinstance(error, subprocess.CalledProcessError) and error.returncode == 1:
            process = "process-absent"
    else:
        if re.fullmatch(r"[1-9][0-9]*", candidate):
            pid, process = candidate, "process-present"
        elif not candidate:
            process = "process-absent"
    try:
        power = adb("shell", "dumpsys", "power", timeout=5)
        match = re.search(r"^\s*mWakefulness=(Awake|Asleep|Dozing|Dreaming)\s*$", power, re.M)
        display = match.group(1).lower() if match else "unknown"
    except (subprocess.CalledProcessError, subprocess.TimeoutExpired):
        display = "unavailable"
    try:
        input_focus = field_input_focus(adb("shell", "dumpsys", "input", timeout=5))
    except (subprocess.CalledProcessError, subprocess.TimeoutExpired):
        input_focus = "unavailable"
    return (f"display={display}; qa={process}; activity={expo_rsa_activity_state(pid) if pid else 'unknown'}; "
            f"input={input_focus}; crash={transport_crash_state()}")


def check_field_qa(*, software_emulator):
    # This profile runs the real diagnostics screen, not an auto-run Expo root.
    adb("shell", "cmd", "connectivity", "airplane-mode", "enable", timeout=10)
    adb("shell", "svc", "wifi", "disable", timeout=10)
    if (adb("shell", "settings", "get", "global", "airplane_mode_on", timeout=5).strip() != "1"
            or adb("shell", "settings", "get", "global", "wifi_on", timeout=5).strip() != "0"):
        raise RuntimeError("Field QA emulator did not enter airplane mode with Wi-Fi off")
    outcome = transport_start_state(adb("shell", "am", "start", "-a", "android.intent.action.VIEW",
                                        "-d", "dualmind-qa://settings", "-n", f"{QA}/.MainActivity", timeout=30))
    if outcome != "intent-issued":
        raise RuntimeError("Android did not accept the field QA settings launch")
    print("Field QA settings intent issued for MainActivity", flush=True)
    try:
        if software_emulator:
            toggle = find(DIAGNOSTICS, software_cold_start=True, startup_timeout=120)
        else:
            wait_for_software_qa_window(timeout=45)
            toggle = find(DIAGNOSTICS)
    except (RuntimeError, subprocess.CalledProcessError, subprocess.TimeoutExpired):
        print(f"Field QA startup: {field_startup_diagnostics()}", flush=True)
        raise
    require_field_window_for_tap()
    input_event("tap", *map(str, toggle))
    find(FIELD_PROBE)
    before = hierarchy()
    if field_result(before) != "pending":
        raise RuntimeError("Unexpected field QA result before the tap")
    button = point(before, FIELD_PROBE)
    if not button:
        raise RuntimeError("Field QA button was no longer actionable before the tap")
    require_field_window_for_tap()
    input_event("tap", *map(str, button))
    for _ in range(5):
        result = field_result(hierarchy())
        if result == "failed":
            raise RuntimeError("The Android field QA check reported failure")
        if result == "passed":
            print("PASS: field QA button verified two synthetic turns in airplane mode", flush=True)
            return
        time.sleep(1)
    raise RuntimeError("Android did not display a completed field QA result")


def check_text_turn(*, software_emulator=False):
    diagnostics = (find(DIAGNOSTICS, software_cold_start=True) if software_emulator else find(DIAGNOSTICS))
    input_event("tap", *map(str, diagnostics))
    with text_fixture():
        input_event("tap", *map(str, find(TEXT_PROBE)))
        for _ in range(5):
            nodes = [n for n in hierarchy().iter("node") if n.get("package") == QA]
            texts = {n.get("text", "").strip() for n in nodes}
            if texts.intersection(TEXT_FAILED):
                raise RuntimeError("Android displayed a text fixture failure")
            if texts.intersection(TEXT_RECEIVED):
                break
        else:
            raise RuntimeError("Android did not display the completed synthetic response")
    print("PASS: native Expo text check completed with a synthetic response", flush=True)
    input_event("tap", *map(str, find(("OK", "Ok", "ОК"))))
    position = find(TEXT_PROBE)
    with text_fixture(hold_open=True) as read:
        input_event("tap", *map(str, position))
        wait_fixture_line(read, "local-text: first-chunk", 12)
        input_event("keyevent", "KEYCODE_HOME")
        wait_fixture_line(read, "local-text: peer-closed", 7)
        lines = read().splitlines()
        if (lines.count("local-text: first-chunk") != 1 or lines.count("local-text: peer-closed") != 1
                or "local-text: peer-close-not-observed" in lines):
            raise RuntimeError(f"Unexpected text fixture log:\n{read()}")
    print("PASS: backgrounding the QA app closed the native Expo socket before completion", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--phone-preflight", metavar="QA_VERSION", type=int)
    mode.add_argument("--phone-run", metavar="QA_VERSION", type=int)
    mode.add_argument("--text-turn", action="store_true")
    mode.add_argument("--text-transport", action="store_true")
    mode.add_argument("--field-qa", action="store_true")
    args = parser.parse_args()
    version = args.phone_preflight if args.phone_preflight is not None else args.phone_run
    if version is None:
        check_emulator(text_turn=args.text_turn, text_transport=args.text_transport, field_qa=args.field_qa)
    else:
        try:
            if not 1 <= version <= 2_147_483_647:
                raise PhoneUnavailable("invalid-QA-version")
            select_phone(version)
            print("phone-preflight: QA screen ready and verified")
            if args.phone_run is not None:
                check_provider()
        except PhoneUnavailable as error:
            print(f"phone-preflight: {error}", file=sys.stderr)
            sys.exit(2)
