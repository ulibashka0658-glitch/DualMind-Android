import { requireOptionalNativeModule } from "expo";
import type { FixtureVerifyRs256 } from "./expo-rsa-catalog-flow-qa";

// Public synthetic fixture only. Private signing material is not retained.
const fixture = {
  "n": "a876a4a46c2257ea2cc5413d282a3720ef073871811b0094470c6f63ff61b721407ce9132d85b9fee1b562e43d378e62e972104d4e09c8fd7a99087df3c580cc422ba7d1619806c3ce455d824617a0950e1e7020b2c8322e825f1c4a8b85c08c662b7d6d3ba06e316c86268a293bebf3891ce8cc6852d139c4c434924eb85351377078515be81dd177f252bf6ca2cfedcc49587c1d898f5a426c6334712b74cffb4cba044702f8a3f0c6e2fb29d569bc89f8787e0ec5f4b93124dae67cb4e62b1d51514b8bf4832912a276603604d802d8e67c986780782426603fa4c9e777a3136b83c2ba058bd60c9daf999020de6467cc53cf0a594d17f3ec2c89188ae0e9",
  "e": "010001",
  "data": "6475616c6d696e642d63692d72733235362e7075626c69632d66697874757265",
  "sig": "466ab03dc8bd18cb3768971a4b65a62493698bc04743b68039af4df5b95e4dde9040e7e6b76ac138f2350bbc2fc1298a2c1825aa21256e6454ce3f49b843630d4f1ae616b6e0c643d351ea65f8f2193058037c99fb00f271c00a95e62fe009b49ea81a5dc03d547d06b87a26be6f265ee94c99f960609a0c6b2d53a6e6df45288c7ce465d8d804cd9f68cf5fb58b11fccfc1f2627cb639b3ea0592a0024f9c6269ee539234c0681810ae8579ea80716efc21c1106c83e14a8c8f6868b444109fc087fa18edc9efb64d7e0f903540b47e7592905de85be268b30a6aaf03fefdebce3e9d7f4ada4368dbd28b030175fc7ddda2128a3c5ff208fc723eb6f1feaea4"
} as const;
type RsaQaBridge = {
  verifyRs256Fixture(modulus: string, exponent: string, data: string, signature: string): Promise<boolean>;
};

function readBridge() {
  const bridge = requireOptionalNativeModule<RsaQaBridge>("DualMindLoopbackBrowserQA");
  if (!bridge || typeof bridge.verifyRs256Fixture !== "function") throw new Error("Local RSA module unavailable");
  return bridge;
}

function encodeHex(bytes: Uint8Array) {
  return Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
}

export const verifyExpoLocalRs256: FixtureVerifyRs256 = async (input, signal) => {
  if (signal?.aborted) throw new Error("Local RSA check cancelled");
  const verified = await readBridge().verifyRs256Fixture(
    encodeHex(input.modulus), encodeHex(input.exponent), encodeHex(input.data), encodeHex(input.signature),
  );
  if (signal?.aborted) throw new Error("Local RSA check cancelled");
  return verified;
};

export async function checkExpoLocalRsaFixture(signal: AbortSignal) {
  if (signal.aborted) throw new Error("Local RSA check cancelled");
  const bridge = readBridge();
  const correct = await bridge.verifyRs256Fixture(fixture.n, fixture.e, fixture.data, fixture.sig);
  if (correct !== true || signal.aborted) throw new Error("Local RSA verification did not pass");
  const invalid = await bridge.verifyRs256Fixture(fixture.n, fixture.e, "00" + fixture.data.slice(2), fixture.sig);
  if (invalid !== false || signal.aborted) throw new Error("Local RSA did not reject changed data");
}
