#!/usr/bin/env bash
# Run only on an isolated public hosted runner, never against a connected phone.
set -euo pipefail
[[ "${GITHUB_ACTIONS:-}" == true && "${RUNNER_ENVIRONMENT:-}" == github-hosted &&
  "${RUNNER_OS:-}" == Linux && "${GITHUB_REPOSITORY:-}" == ulibashka0658-glitch/DualMind-Android &&
  "${GITHUB_REF:-}" == refs/heads/maid-base && "${DUALMIND_ANDROID_QA:-}" == 1 ]] || {
  echo "This smoke test requires the isolated GitHub Android QA job" >&2; exit 2;
}
apk=${1:?x86_64 QA APK required}
mode=${2:-}
[[ $# -le 2 && ( -z "$mode" || "$mode" == --text-turn || "$mode" == --text-transport || "$mode" == --field-qa ) ]] || exit 2
if [[ "$mode" == --text-transport ]]; then
  [[ "${DUALMIND_CI_EXPO_TRANSPORT:-0}" == 1 && "${GITHUB_EVENT_NAME:-}" == push ]] || exit 2
else
  [[ "${DUALMIND_CI_EXPO_TRANSPORT:-0}" != 1 ]] || exit 2
fi
button_flag="${DUALMIND_CI_EXPO_BUTTON:-0}"
[[ "$button_flag" == 0 || ( "$button_flag" == 1 && "$mode" == --text-transport ) ]] || exit 2
continuity_flag="${DUALMIND_CI_EXPO_CONTINUITY:-0}"
[[ "$continuity_flag" == 0 || ( "$continuity_flag" == 1 && "$mode" == --text-transport && "$button_flag" == 0 ) ]] || exit 2
rsa_flag="${DUALMIND_CI_ANDROID_RSA:-0}"
[[ "$rsa_flag" == 0 || ( "$rsa_flag" == 1 && "$mode" == --text-transport && "$continuity_flag" == 1 && "$button_flag" == 0 ) ]] || exit 2
rsa_expo_flag="${DUALMIND_CI_ANDROID_RSA_EXPO:-0}"
[[ "$rsa_expo_flag" == 0 || ( "$rsa_expo_flag" == 1 && "$mode" == --text-transport && "$continuity_flag" == 1 && "$button_flag" == 0 && "$rsa_flag" == 0 ) ]] || exit 2
field_flag="${DUALMIND_ANDROID_FIELD_QA:-0}"
if [[ "$mode" == --field-qa ]]; then
  [[ "$field_flag" == 1 && "${GITHUB_EVENT_NAME:-}" == push ]] || exit 2
else
  [[ "$field_flag" == 0 ]] || exit 2
fi
play_image_flag="${DUALMIND_CI_ANDROID_PLAY_IMAGE:-0}"
[[ "$play_image_flag" == 0 || ( "$play_image_flag" == 1 && "$rsa_expo_flag" == 1 && "$field_flag" == 0 ) ]] || exit 2
emulator_env=(env)
emulator_args=()
if [[ -c /dev/kvm && -r /dev/kvm && -w /dev/kvm ]]; then
  acceleration=on
  boot_budget=220
elif [[ "$mode" == --text-turn || "$mode" == --text-transport || "$mode" == --field-qa ]]; then
  # The public hosted runner may not expose KVM. Keep the same runner and privileges.
  acceleration=off
  emulator_env+=(ANDROID_I_WANT_MY_TCG=yes)
  emulator_args+=(-verbose)
  boot_budget=540
  # The Play image reached ADB but missed the original software boot deadline.
  if [[ "$play_image_flag" == 1 ]]; then boot_budget=720; fi
  echo "KVM unavailable; running the text smoke test in software emulation"
else
  echo "No accessible /dev/kvm; no Android runtime check was performed" >&2
  exit 2
fi
[[ -f "$apk" && "$apk" == */app-x86_64-release.apk ]]
[[ -z "$(adb devices | awk 'NR > 1 && NF {print}')" ]] || {
  echo "Refusing to use a runner with another ADB device" >&2; exit 2;
}
t=$(mktemp -d)
export ANDROID_AVD_HOME="$t/avd"
mkdir -p "$ANDROID_AVD_HOME"
pid=""
cleanup() {
  if [[ -n "$pid" ]]; then kill "$pid" 2>/dev/null || true; wait "$pid" 2>/dev/null || true; fi
  rm -rf -- "$t"
}
trap cleanup EXIT
image='system-images;android-35;google_apis;x86_64'
avd_device=()
if [[ "$play_image_flag" == 1 ]]; then
  # Opt-in alternate SDK image for capability checks only. No account or browser launch.
  image='system-images;android-35;google_apis_playstore;x86_64'
  avd_device=(--device pixel_6)
elif [[ "$acceleration" == off ]]; then
  # Local synthetic exchange does not need Google APIs or Play services.
  image='system-images;android-35;default;x86_64'
fi
echo "Installing Android SDK packages ($image)"
sdkmanager emulator "$image"
echo "Creating isolated AVD"
printf 'no\n' | avdmanager create avd --name dualmind-ci-smoke --package "$image" "${avd_device[@]}"
if [[ "$acceleration" == off && ( "$mode" == --text-turn || "$mode" == --field-qa || "$play_image_flag" == 1 ) ]]; then
  # Reduce software rendering load without shrinking Android's logical UI width.
  # Only the temporary AVD config is edited, never a connected device.
  config="$ANDROID_AVD_HOME/dualmind-ci-smoke.avd/config.ini"
  [[ -f "$config" && ! -L "$config" ]] || { echo "Missing isolated Android AVD config" >&2; exit 1; }
  sed -i -E '/^hw\.lcd\.(width|height|density)[[:space:]]*=/d' "$config"
  printf '%s\n' 'hw.lcd.width=540' 'hw.lcd.height=960' 'hw.lcd.density=213' >> "$config"
  echo "Software UI AVD framebuffer configured: 540x960 at 213 dpi"
fi
echo "Starting Android emulator (acceleration=$acceleration, boot budget=${boot_budget}s)"
"${emulator_env[@]}" "$ANDROID_HOME/emulator/emulator" -avd dualmind-ci-smoke -port 5554 -accel "$acceleration" \
  -no-window -no-snapshot -no-boot-anim -no-audio -gpu swiftshader_indirect "${emulator_args[@]}" >"$t/emulator.log" 2>&1 &
pid=$!
serial=emulator-5554
diagnose_boot() {
  echo "Android emulator startup diagnostics (acceleration=$acceleration)"
  if [[ -s "$t/emulator.log" ]]; then tail -40 "$t/emulator.log"; else echo "No emulator log output"; fi
  echo "ADB state:"
  timeout 3 adb -s "$serial" get-state || true
  echo "Boot properties:"
  timeout 3 adb -s "$serial" shell 'getprop sys.boot_completed; getprop init.svc.bootanim' || true
}
ready=no
boot_deadline=$((SECONDS + boot_budget))
while (( SECONDS < boot_deadline )); do
  if ! kill -0 "$pid" 2>/dev/null; then diagnose_boot; echo "Android emulator exited before boot"; exit 1; fi
  if [[ "$(timeout 3 adb -s "$serial" shell getprop sys.boot_completed 2>/dev/null | tr -d '\r' || :)" == 1 ]]; then
    ready=yes
    break
  fi
  sleep 2
done
[[ "$ready" == yes ]] || { diagnose_boot; echo "Android emulator did not boot (acceleration=$acceleration, budget=${boot_budget}s)"; exit 1; }
echo "Android boot completed; verifying emulator identity before installation"
adb -s "$serial" emu avd name | tr -d '\r' | grep -Fxq dualmind-ci-smoke
test "$(adb -s "$serial" shell getprop ro.kernel.qemu | tr -d '\r')" = 1
package_budget=60
package_deadline=$((SECONDS + package_budget))
check_package_service() {
  local packages
  packages="$(timeout 5 adb -s "$serial" shell pm path android 2>/dev/null)" || return 1
  grep -q '^package:/' <<< "$packages"
}
package_ready=no
while (( SECONDS < package_deadline )); do
  if ! kill -0 "$pid" 2>/dev/null; then break; fi
  if check_package_service; then
    package_ready=yes
    break
  fi
  sleep 2
done
if [[ "$package_ready" != yes ]]; then
  diagnose_boot
  echo "Android Package Manager not ready; APK was not installed" >&2
  exit 1
fi
if [[ "$rsa_expo_flag" == 1 ]]; then
  # Only query the isolated AVD's Package Manager; neither URI is opened.
  # HTTPS tests browser availability separately from handling a local HTTP return.
  capture_tab_query() {
    local output=$1
    shift
    if ! timeout 6 adb -s "$serial" shell cmd package "$@" >"$output" 2>/dev/null; then
      rm -f -- "$output"
    fi
  }
  capture_tab_query "$t/tab-https" query-activities --components --user 0 \
    --query-flags 65536 -a android.intent.action.VIEW -c android.intent.category.BROWSABLE \
    -d https://example.invalid/
  capture_tab_query "$t/tab-loopback" query-activities --components --user 0 \
    --query-flags 65536 -a android.intent.action.VIEW -c android.intent.category.BROWSABLE \
    -d http://127.0.0.1/
  capture_tab_query "$t/tab-services" query-services --components --user 0 \
    -a android.support.customtabs.action.CustomTabsService
  python -B tools/local-dialogue/android_custom_tabs_capability.py "$t/tab-https" "$t/tab-loopback" "$t/tab-services"
fi
echo "Android Package Manager ready; installing QA APK"
if ! adb -s "$serial" install "$apk"; then
  if ! check_package_service; then
    echo "Android Package Manager unavailable after the failed install; no retry attempted" >&2
  fi
  echo "Recent Android system event counts:"
  timeout 6 adb -s "$serial" logcat -d -b events -t 120 \
    | grep -Eo ' (boot_progress_system_run|boot_progress_pms_ready|am_crash|am_anr)[[:space:]]*:' \
    | sort | uniq -c || true
  exit 1
fi
if [[ "$rsa_flag" == 1 ]]; then
  python -B tools/android_qa_emulator_smoke.py "$mode"
  exit
fi
# Expo launches an Activity, unlike the ART-only test. Use the same
# keyguard preparation as the other UI/Expo probes on this temporary AVD.
adb -s "$serial" shell input keyevent 82
if [[ "$rsa_expo_flag" == 1 ]]; then
  software_emulator=0
  if [[ "$acceleration" == off ]]; then software_emulator=1; fi
  DUALMIND_QA_SOFTWARE_EMULATOR="$software_emulator" python -B tools/android_qa_emulator_smoke.py "$mode"
  exit
fi
if [[ "$mode" == --field-qa ]]; then
  # Only the verified disposable AVD is connected here; do not rely on MENU
  # waking the display before starting the real React Native Activity.
  adb -s "$serial" shell input keyevent KEYCODE_WAKEUP
  adb -s "$serial" shell wm dismiss-keyguard
  software_emulator=0
  if [[ "$acceleration" == off ]]; then software_emulator=1; fi
  DUALMIND_QA_SOFTWARE_EMULATOR="$software_emulator" python -B tools/android_qa_emulator_smoke.py "$mode"
  exit
fi
adb -s "$serial" reverse tcp:18766 tcp:18766
if [[ "$mode" == --text-transport ]]; then
  python -B tools/android_qa_emulator_smoke.py "$mode"
  exit
fi
adb -s "$serial" shell am start -W -a android.intent.action.VIEW \
  -d 'dualmind-qa://settings' -p com.danemadsen.maid.qa
if [[ -n "$mode" ]]; then
  software_emulator=0
  if [[ "$acceleration" == off ]]; then software_emulator=1; fi
  DUALMIND_QA_SOFTWARE_EMULATOR="$software_emulator" python -B tools/android_qa_emulator_smoke.py "$mode"
else
  python -B tools/android_qa_emulator_smoke.py
fi
