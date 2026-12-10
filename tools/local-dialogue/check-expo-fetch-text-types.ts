import type { fetch as expoFetch } from "expo/fetch";
import type { exchangeChatGptPlanTextTurn } from "../../context/language-model/chatgpt-plan-text-turn";

type TextTransport = Parameters<typeof exchangeChatGptPlanTextTurn>[1];
type Assert<T extends true> = T;

// TypeScript verifies that no cast or copy is needed for either response.
export type ExpoResponseFits = Assert<ReturnType<typeof expoFetch> extends ReturnType<TextTransport> ? true : false>;
export type WebResponseFits = Assert<ReturnType<typeof fetch> extends ReturnType<TextTransport> ? true : false>;
