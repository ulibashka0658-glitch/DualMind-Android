import { fetch as expoFetch } from "expo/fetch";
import { exchangeChatGptPlanTextTurn } from "../../context/language-model/chatgpt-plan-text-turn";

const fixtureUrl = "http://127.0.0.1:18766/completed";
const expected = "Локальный ответ 🌿";

/** QA-only entry point: fixed local fixture; never takes account data or chat history. */
export async function checkExpoLocalTextTurn(signal: AbortSignal): Promise<void> {
  const text = await exchangeChatGptPlanTextTurn({
    model: "fixture-model",
    grantedScopes: ["chatgpt.tokens.use.direct"],
    requireServerOutputCap: false,
    messages: [{ role: "user", content: "Локальный вопрос" }],
  }, (body, innerSignal) => expoFetch(fixtureUrl, {
    method: "POST",
    credentials: "omit",
    redirect: "error",
    headers: { "content-type": "application/json" },
    body,
    signal: innerSignal,
  }), signal);
  if (text !== expected) throw new Error("Unexpected local fixture response");
}
