import * as Crypto from "expo-crypto";
import * as SecureStore from "expo-secure-store";
import { createChatGptPlanHostIdLoader } from "./chatgpt-plan-host-id";

const KEY = "dualmind.chatgpt.plan.host-id.v1";
const options = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };

/**
 * The app's sole loader. Concurrent calls share one operation in this JS runtime;
 * SecureStore does not provide compare-and-set across separate runtimes or processes.
 * Call only from an explicit sign-in flow. Importing does not access storage.
 */
export const loadChatGptPlanHostId = createChatGptPlanHostIdLoader({
  async read() {
    if (!await SecureStore.isAvailableAsync()) throw new Error("Local storage unavailable");
    return SecureStore.getItemAsync(KEY, options);
  },
  write: value => SecureStore.setItemAsync(KEY, value, options),
  randomUUID: () => Crypto.randomUUID(),
});
