import { applicationId } from "expo-application";
import { randomUUID } from "expo-crypto";
import { Platform } from "react-native";
import { verifyExpoLocalRs256 } from "./expo-chatgpt-plan-rsa-qa";
import { checkLocalRsaCatalogFlow } from "./expo-rsa-catalog-flow-qa";
import { checkLocalConsentPreflight } from "./expo-rsa-consent-qa";

/** Explicit manual QA. All authorization, catalog and text data stays in the fixture. */
export async function checkExpoFieldRsaCatalog(signal: AbortSignal): Promise<void> {
  if (Platform.OS !== "android" || applicationId !== "com.danemadsen.maid.qa" || signal.aborted) {
    throw new Error("DUALMIND_ANDROID_FIELD_QA_V1 refused");
  }
  await checkLocalConsentPreflight(signal);
  if (signal.aborted) throw new Error("Offline field QA cancelled");
  await checkLocalRsaCatalogFlow(verifyExpoLocalRs256, signal, randomUUID().replace(/-/g, "").toLowerCase());
}
