import { randomUUID } from "expo-crypto";
import { openAuthSessionAsync } from "expo-web-browser";
import { isBrowserDiagnosticReturn, isBrowserReturnDiagnosticEnabled, runBrowserReturnDiagnostic } from "@/context/language-model/browser-return-diagnostic";

jest.mock("expo-web-browser", () => ({ openAuthSessionAsync: jest.fn() }));
jest.mock("expo-application", () => ({ applicationId: "com.danemadsen.maid.qa" }));
jest.mock("expo-crypto", () => ({ randomUUID: jest.fn() }));
const state = "01234567-abcd-0123-abcd-0123456789ab";
const query = "?qa_browser_state=" + state;

test("returns only to the scoped QA route with the current unexpired fixture state", () => {
  expect(isBrowserReturnDiagnosticEnabled("com.danemadsen.maid")).toBe(false);
  expect(isBrowserReturnDiagnosticEnabled("com.danemadsen.maid.qa")).toBe(true);
  expect(isBrowserDiagnosticReturn("dualmind-qa://settings" + query, state, 10)).toBe(true);
  expect(isBrowserDiagnosticReturn("dualmind-qa://settings/" + query, state, 10)).toBe(true);
  for (const invalid of [
    "maid://settings" + query, "dualmind-qa://chat" + query,
    "dualmind-qa://settings" + query + "&qa_browser_state=" + state,
    "dualmind-qa://settings" + query + "#fragment",
    "dualmind-qa://settings?qa_browser_state=wrong",
  ]) {
    expect(isBrowserDiagnosticReturn(invalid, state, 10)).toBe(false);
  }
  expect(isBrowserDiagnosticReturn("dualmind-qa://settings" + query, state, 120001)).toBe(false);
});


test.each([
  ["matching return", { type: "success", url: "dualmind-qa://settings" + query }, "verified-return"],
  ["different state", { type: "success", url: "dualmind-qa://settings?qa_browser_state=wrong" }, "unexpected-return"],
  ["dismissal", { type: "dismiss" }, "not-returned"],
  ["cancellation", { type: "cancel" }, "not-returned"],
] as const)("browser diagnostic distinguishes %s", async (_scenario, browserResult, result) => {
  const open = jest.mocked(openAuthSessionAsync);
  open.mockClear();
  open.mockResolvedValueOnce(browserResult);
  jest.mocked(randomUUID).mockReturnValueOnce(state);
  await expect(runBrowserReturnDiagnostic()).resolves.toEqual({ session: state, result });
  expect(open).toHaveBeenCalledTimes(1);
  expect(open).toHaveBeenCalledWith(
    "http://127.0.0.1:18767/qa-browser?state=" + state,
    "dualmind-qa://settings",
  );
});
