import { isBrowserDiagnosticReturn, isBrowserReturnDiagnosticEnabled } from "@/context/language-model/browser-return-diagnostic";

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
