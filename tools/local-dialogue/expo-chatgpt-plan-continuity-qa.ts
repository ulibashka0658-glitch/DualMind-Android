import { localFixtureQuestion, sendExpoFixtureTurn } from "./expo-chatgpt-plan-text-qa";

const prefix = "Локальный ответ 🌿 ";
const followup = { role: "user", content: "Повтори контекст" } as const;

/** Two synthetic turns for isolated Expo QA only; no account or saved history. */
export async function checkExpoLocalTextContinuity(signal: AbortSignal): Promise<void> {
  const first = await sendExpoFixtureTurn([localFixtureQuestion], signal);
  if (signal.aborted) throw new Error("ChatGPT text request cancelled");
  const nonce = first.startsWith(prefix) ? first.slice(prefix.length) : "";
  if (nonce.length !== 24 || /[^a-f0-9]/.test(nonce)) {
    throw new Error("Unexpected local continuity response");
  }
  const next = await sendExpoFixtureTurn([
    localFixtureQuestion,
    { role: "assistant", content: first },
    followup,
  ], signal);
  if (next !== "Контекст подтверждён") throw new Error("Unexpected local continuity response");
}
