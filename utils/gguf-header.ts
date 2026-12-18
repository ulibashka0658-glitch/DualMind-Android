import * as FileSystem from "expo-file-system/legacy";

// GGUF v2/v3: magic, version, tensor count and metadata count.
const HEADER_BYTES = 4 + 4 + 8 + 8;

/** Screen the fixed prefix only. The native loader must still parse the metadata. */
export async function requireGGUFHeader(fileUri: string, fileSize?: number): Promise<void> {
  if (fileSize !== undefined && fileSize < HEADER_BYTES) throw new Error("Incomplete GGUF header");

  // Android may return a short read before EOF. Each successful read must advance.
  let prefix = "";
  while (prefix.length < HEADER_BYTES) {
    const remaining = HEADER_BYTES - prefix.length;
    const b64 = await FileSystem.readAsStringAsync(fileUri, {
      encoding: FileSystem.EncodingType.Base64,
      length: remaining,
      position: prefix.length,
    });
    const chunk = globalThis.atob ? globalThis.atob(b64) : Buffer.from(b64, "base64").toString("binary");
    if (!chunk.length || chunk.length > remaining) throw new Error("Incomplete GGUF header");
    prefix += chunk;
  }
  if (!prefix.startsWith("GGUF")) throw new Error("Invalid GGUF header");
  // llama.rn 0.12.6 reads a native uint32_t. Android targets are little-endian.
  const version = prefix.slice(4, 8);
  if (version !== "\x02\0\0\0" && version !== "\x03\0\0\0") {
    throw new Error("Unsupported GGUF version");
  }
}
