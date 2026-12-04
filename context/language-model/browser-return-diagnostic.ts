import { applicationId } from "expo-application";
import { randomUUID } from "expo-crypto";
import { openAuthSessionAsync } from "expo-web-browser";

export const QA_BROWSER_CALLBACK = "dualmind-qa://settings";
const QA_PACKAGE = "com.danemadsen.maid.qa";
const MAX_AGE_MS = 120_000;
const NONCE = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

export const isBrowserReturnDiagnosticEnabled = (packageName: string | null) => packageName === QA_PACKAGE;

export function isBrowserDiagnosticReturn(url: string, nonce: string, elapsedMs: number): boolean {
  if (!NONCE.test(nonce) || !Number.isFinite(elapsedMs) || elapsedMs < 0 || elapsedMs > MAX_AGE_MS) return false;
  const query = "?qa_browser_state=" + nonce;
  return url === QA_BROWSER_CALLBACK + query || url === QA_BROWSER_CALLBACK + "/" + query;
}

export async function runBrowserReturnDiagnostic() {
  if (!isBrowserReturnDiagnosticEnabled(applicationId)) {
    throw new Error("Browser return diagnostic is available only in the QA app");
  }
  const session = randomUUID();
  const started = Date.now();
  const testPage = "http://127.0.0.1:18767/qa-browser?state=" + session;
  const result = await openAuthSessionAsync(testPage, QA_BROWSER_CALLBACK);
  return {
    session,
    result: result.type === "success"
      ? isBrowserDiagnosticReturn(result.url, session, Date.now() - started)
        ? "verified-return"
        : "unexpected-return"
      : "not-returned",
  };
}
