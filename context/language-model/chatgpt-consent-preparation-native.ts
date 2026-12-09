import { loadChatGptPlanHostId } from "./chatgpt-plan-host-id-native";
import { prepareUserInitiatedChatGptConsent, type ChatGptConsentPreparation } from "./chatgpt-consent-preparation";

/** Native composition for a future foreground sign-in action. Not connected to a screen. */
export const prepareNativeChatGptConsent = (request: ChatGptConsentPreparation) =>
  prepareUserInitiatedChatGptConsent(request, loadChatGptPlanHostId);
