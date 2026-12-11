import { fetch as expoFetch } from "expo/fetch";
import { exchangeChatGptPlanTextTurn } from "../../context/language-model/chatgpt-plan-text-turn";

const fixtureUrl = "http://127.0.0.1:18766/completed";
const expected = "Локальный ответ 🌿";
export const localFixtureQuestion = { role: "user", content: "Локальный вопрос" } as const;

type FixtureMessages = Parameters<typeof exchangeChatGptPlanTextTurn>[0]["messages"];

/** Fixed QA transport; not an account or app-history entry point. */
export function sendExpoFixtureTurn(messages: FixtureMessages, signal: AbortSignal): Promise<string> {
  return exchangeChatGptPlanTextTurn({
    model: "fixture-model",
    grantedScopes: ["chatgpt.tokens.use.direct"],
    requireServerOutputCap: false,
    messages,
  }, (body, innerSignal) => expoFetch(fixtureUrl, {
    method: "POST",
    credentials: "omit",
    redirect: "error",
    headers: { "content-type": "application/json" },
    body,
    signal: innerSignal,
  }), signal);
}

/** QA-only entry point: fixed local fixture; never takes account data or chat history. */
export async function checkExpoLocalTextTurn(signal: AbortSignal): Promise<void> {
  const text = await sendExpoFixtureTurn([localFixtureQuestion], signal);
  if (text !== expected) throw new Error("Unexpected local fixture response");
}
