import { isExpoLoopbackDiagnosticEnabled } from "../context/language-model/expo-loopback-availability";

test("the native HTTP probe is not enabled in the ordinary release", () => {
  expect(isExpoLoopbackDiagnosticEnabled(false, "com.danemadsen.maid")).toBe(false);
  expect(isExpoLoopbackDiagnosticEnabled(false, null)).toBe(false);
  expect(isExpoLoopbackDiagnosticEnabled(false, "com.danemadsen.maid.qa.other")).toBe(false);
  expect(isExpoLoopbackDiagnosticEnabled(false, "com.danemadsen.maid.qa")).toBe(true);
  expect(isExpoLoopbackDiagnosticEnabled(true, "com.danemadsen.maid.debug")).toBe(true);
});
