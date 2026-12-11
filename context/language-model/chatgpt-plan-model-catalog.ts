import { isChatGptPlanModelSlug } from "./chatgpt-plan-request-body";

const MAX_ENTRIES = 256;
const MAX_DISPLAY_NAME = 96;

export type ChatGptPlanModel = Readonly<{ slug: string; displayName: string }>;

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

/**
 * Parse a size-bounded JSON document for the currently selected ChatGPT account.
 * Callers must bound the bytes before parsing that document and discard it after
 * an account switch. This function owns no token, network or cache.
 * See https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference
 */
export function parseChatGptPlanModelCatalog(value: unknown): ChatGptPlanModel[] {
  const models = asRecord(value)?.models;
  if (!Array.isArray(models) || models.length > MAX_ENTRIES) {
    throw new Error("ChatGPT model catalog unavailable");
  }
  const visible: ChatGptPlanModel[] = [];
  const seen = new Set<string>();
  for (const raw of models) {
    const row = asRecord(raw);
    if (!row || typeof row.visibility !== "string") {
      throw new Error("ChatGPT model catalog unavailable");
    }
    if (row.visibility !== "list") continue;
    const { slug, display_name: displayName } = row;
    if (!isChatGptPlanModelSlug(slug) || seen.has(slug) || typeof displayName !== "string" ||
        displayName.length > MAX_DISPLAY_NAME || !displayName.trim() ||
        /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(displayName)) {
      throw new Error("ChatGPT model catalog unavailable");
    }
    seen.add(slug);
    visible.push({ slug, displayName });
  }
  return visible;
}
