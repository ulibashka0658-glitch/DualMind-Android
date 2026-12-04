// The probe remains unavailable in a production release, even if its JS bundle is shared.
export function isExpoLoopbackDiagnosticEnabled(development: boolean, applicationId: string | null): boolean {
  return development || applicationId === "com.danemadsen.maid.qa";
}
