const validUtf8 = Uint8Array.of(0xd0, 0xaf, 0xf0, 0x9f, 0x8c, 0xbf);
const malformed = [Uint8Array.of(0xc0, 0xaf), Uint8Array.of(0xe2, 0x82)];

function rejectsMalformed(bytes: Uint8Array): boolean {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  try {
    decoder.decode(bytes);
    return false;
  } catch {
    return true;
  }
}

/** Check the actual runtime before allowing a transport to send text. */
export function requireChatGptPlanTextRuntime(): void {
  try {
    const encoded = new TextEncoder().encode("Я🌿");
    if (encoded.length === validUtf8.length && validUtf8.every((byte, i) => byte === encoded[i]) &&
        new TextDecoder("utf-8", { fatal: true }).decode(validUtf8) === "Я🌿" &&
        malformed.every(rejectsMalformed)) return;
  } catch {
    // Constructor support varies. Never expose a platform exception or open a request.
  }
  throw new Error("ChatGPT text runtime unavailable");
}
