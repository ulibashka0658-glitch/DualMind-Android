export type SpeechDraft = { text: string; hypothesis: string; phase: "idle" | "starting" | "recording" };

export type SpeechDraftAction =
  | { type: "edit"; text: string }
  | { type: "begin" }
  | { type: "start" }
  | { type: "end" }
  | { type: "segment"; transcript: string; isFinal: boolean };

export const initialSpeechDraft: SpeechDraft = { text: "", hypothesis: "", phase: "idle" };

export function reduceSpeechDraft(state: SpeechDraft, action: SpeechDraftAction): SpeechDraft {
  switch (action.type) {
    case "edit":
      return { ...state, text: action.text, hypothesis: "" };
    case "begin":
      return { ...state, phase: "starting", hypothesis: "" };
    case "start":
      return state.phase === "starting" ? { ...state, phase: "recording" } : state;
    case "end":
      return { ...state, phase: "idle", hypothesis: "" };
    case "segment": {
      if (state.phase !== "recording" || !action.transcript.trim()) return state;
      const base = state.hypothesis && state.text.endsWith(state.hypothesis)
        ? state.text.slice(0, -state.hypothesis.length) : state.text;
      const glue = base.trim() && !/\s$/.test(base) ? " " : "";
      return { ...state, text: base + glue + action.transcript, hypothesis: action.isFinal ? "" : action.transcript };
    }
  }
}
