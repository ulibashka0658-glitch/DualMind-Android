import { applyStreamedChatResponse } from "@/utilities/streamed-chat-response";
import { MaterialIconButton } from "@/components/buttons/icon-button";
import { useChat, useLLM, useSystem } from "@/context";
import getMetadata from "@/utilities/metadata";
import { createDictationSubmission, createLegacyDictationLifetime } from "@/utilities/dictation-submission";
import { createScopedDictation } from "@/utilities/scoped-dictation";
import type { SpeechDraftAction } from "@/utilities/speech-draft";
import { applicationId } from "expo-application";
import { randomUUID } from "expo-crypto";
import { ImagePickerAsset } from "expo-image-picker";
import { ExpoSpeechRecognitionModule } from "expo-speech-recognition";
import { addNode, getConversation, updateContent } from "message-nodes";
import { Dispatch, SetStateAction, useLayoutEffect, useRef, useState } from "react";
import { AppState, Platform, Text, View } from "react-native";

type SpeechOptions = Parameters<typeof ExpoSpeechRecognitionModule.start>[0];
type ScopedBridge = {
  dualmindSpeechVersion?: () => number;
  dualmindSpeechStart?: (id: string, options: SpeechOptions) => void;
  dualmindSpeechStop?: (id: string) => void;
  dualmindSpeechCancel?: (id: string) => void;
  addListener: (name: "dualmindSpeechV1", listener: (event: unknown) => void) => { remove(): void };
};
const speechOptions: SpeechOptions = {
  lang: "ru-RU", interimResults: true, continuous: true, addsPunctuation: true,
  androidIntentOptions: {
    EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS: 10000,
    EXTRA_MASK_OFFENSIVE_WORDS: false,
  },
};

interface PromptButtonProps {
  promptText: string; 
  dispatchDraft: Dispatch<SpeechDraftAction>;
  screenFocused?: boolean;
  images: Array<ImagePickerAsset>;
  setImages: Dispatch<SetStateAction<Array<ImagePickerAsset>>>;
};

function PromptButton({ promptText, dispatchDraft, screenFocused = true, images, setImages }: PromptButtonProps) {
  const { mappings, setMappings, root, setRoot } = useChat();
  const { colorScheme, systemPrompt } = useSystem();
  const LLM = useLLM();

  const [dictating, setDictating] = useState(false);
  const [startingDictation, setStartingDictation] = useState(false);
  const starting = useRef(false);
  const scoped = useRef<ReturnType<typeof createScopedDictation> | null>(null);
  const [qaPhase, setQaPhase] = useState("idle");
  const submission = useRef(createDictationSubmission()).current;
  const legacy = useRef(createLegacyDictationLifetime()).current;
  const focused = useRef(screenFocused);
  const dictationRoot = useRef(root);
  const focusChange = useRef<(value: boolean) => void>(() => {});
  useLayoutEffect(() => {
    const changedChat = dictationRoot.current !== root;
    dictationRoot.current = root;
    focused.current = screenFocused;
    // The drawer can select a different chat without leaving the same route.
    // End the old recording before allowing a fresh press in the selected chat.
    if (changedChat && screenFocused) focusChange.current(false);
    focusChange.current(screenFocused);
  }, [root, screenFocused]);

  const prompt = () => {
    if (!LLM.ready) return;

    let next = mappings;
    let parent: string | undefined;

    if (root) {
      const thread = getConversation(mappings, root);
      parent = thread[thread.length - 1].id;
    } else {
      parent = randomUUID();
      next = addNode<string>(
        next,
        parent,
        "system",
        systemPrompt || "You are a helpful assistant.",
        parent,
        undefined,
        undefined,
        { title: "New Chat", ...getMetadata() }
      );
    }

    const id = randomUUID();
    next = addNode<string>(next, id, "user", promptText, root || parent, parent, undefined, getMetadata());
    dispatchDraft({ type: "edit", text: "" });

    if (images.length > 0) {
      const filePaths: Array<string> = [];

      for (const image of images) {
        if (image.base64 && image.mimeType) {
          filePaths.push(`data:${image.mimeType};base64,${image.base64}`);
        }
      }

      next = updateContent(next, id, prev => prev, meta => ({
        ...meta,
        images: filePaths,
      }));
      setImages([]);
    }

    const responseId = randomUUID();
    next = addNode<string>(
      next,
      responseId,
      "assistant",
      "",
      root || parent,
      id,
      undefined,
      {
        ...getMetadata(),
        ...LLM.parameters,
        provider: LLM.type.toLowerCase().replace(" ", "-"),
        model: LLM.model || LLM.modelKey,
      }
    );

    const target = next[responseId];
    if (!target) return;
    setMappings(next);
    setRoot(root || parent);

    const conversation = getConversation(next, root || parent);

    let buffer = "";
    LLM.prompt(conversation, (chunk: string) => {
      buffer += chunk;
      const content = buffer;
      const updateTime = new Date().toISOString();
      setMappings(prev => applyStreamedChatResponse(prev, target, content, updateTime));
    }, target.root);
  };

  const dictate = async () => {
    if (!focused.current) return;
    if (scoped.current) { await scoped.current.begin(); return; }
    const attempt = legacy.begin();
    if (!attempt) return;
    setStartingDictation(true);
    starting.current = true;
    dispatchDraft({ type: "begin" });
    const finish = () => {
      starting.current = false;
      dispatchDraft({ type: "end" });
      setStartingDictation(false);
    };
    try {
      const perms = await ExpoSpeechRecognitionModule.getPermissionsAsync();
      if (!legacy.isPending(attempt)) return;
      const granted = perms.granted ||
        (perms.canAskAgain && (await ExpoSpeechRecognitionModule.requestPermissionsAsync()).granted);
      if (!legacy.isPending(attempt)) return;
      if (!granted) {
        legacy.release(attempt);
        console.warn("Microphone permission denied.");
        finish();
        return;
      }
    } catch (error) {
      if (!legacy.release(attempt)) return;
      console.error("Error requesting microphone permission:", error);
      finish();
      return;
    }

    if (!legacy.claim(attempt)) return;
    try {
      ExpoSpeechRecognitionModule.start(speechOptions);
    } catch (error) {
      console.error("Error starting speech recognition:", error);
      legacy.finish();
      finish();
    }
  };

  const stopDictation = () => {
    if (scoped.current) { scoped.current.stop(); return; }
    starting.current = false;
    dispatchDraft({ type: "end" });
    try {
      ExpoSpeechRecognitionModule.stop();
    } catch (error) {
      // A bridge error must not strand the recording UI or consume Send.
      setDictating(false);
      setStartingDictation(false);
      console.warn("Unable to stop speech recognition:", error);
      legacy.finish();
      try {
        ExpoSpeechRecognitionModule.abort();
      } catch {
        // The native recognizer is no longer reachable.
      }
    }
  };

  useLayoutEffect(() => {
    if (Platform.OS === "android" && applicationId === "com.danemadsen.maid.qa") {
      const bridge = ExpoSpeechRecognitionModule as unknown as ScopedBridge;
      const start = bridge.dualmindSpeechStart;
      const stop = bridge.dualmindSpeechStop;
      const cancel = bridge.dualmindSpeechCancel;
      if (start && stop && cancel && bridge.dualmindSpeechVersion?.() === 1) {
        const session = createScopedDictation({
          nextId: randomUUID,
          getPermissions: () => ExpoSpeechRecognitionModule.getPermissionsAsync(),
          requestPermissions: () => ExpoSpeechRecognitionModule.requestPermissionsAsync(),
          start: id => start.call(bridge, id, speechOptions),
          stop: id => stop.call(bridge, id),
          cancel: id => cancel.call(bridge, id),
        }, {
          phase: phase => {
            setQaPhase(phase);
            setDictating(phase === "recording");
            if (phase === "permission") dispatchDraft({ type: "begin" });
            if (phase === "recording") dispatchDraft({ type: "start" });
            if (phase === "idle") dispatchDraft({ type: "end" });
          },
          result: (transcript, isFinal) => dispatchDraft({ type: "segment", transcript, isFinal }),
        });
        const listener = bridge.addListener("dualmindSpeechV1", session.receive);
        const appState = AppState.addEventListener("change", state => {
          if (state === "background") session.cancel();
        });
        scoped.current = session;
        focusChange.current = value => { if (!value) session.cancel(); };
        return () => {
          focusChange.current = () => {};
          scoped.current = null;
          session.dispose();
          listener.remove();
          appState.remove();
        };
      }
    }

    let foreground = AppState.currentState !== "background";
    if (foreground && focused.current) legacy.resume();
    const abortLegacy = () => {
      const abort = legacy.suspend();
      starting.current = false;
      if (abort) {
        try { ExpoSpeechRecognitionModule.abort(); } catch { /* Native recognizer may already be gone. */ }
      }
    };
    const pauseLegacy = () => {
      abortLegacy();
      dispatchDraft({ type: "end" });
      setDictating(false);
      setStartingDictation(false);
    };
    focusChange.current = value => {
      if (!value) pauseLegacy();
      else if (foreground) legacy.resume();
    };
    const appState = AppState.addEventListener("change", state => {
      if (state === "active") {
        foreground = true;
        if (focused.current) legacy.resume();
      } else if (state === "background") {
        foreground = false;
        pauseLegacy();
      }
    });
    const startListener = ExpoSpeechRecognitionModule.addListener("start", () => {
      if (!legacy.owns() || !starting.current) return;
      starting.current = false;
      submission.reset();
      dispatchDraft({ type: "start" });
      setDictating(true);
      setStartingDictation(false);
    });

    const endListener = ExpoSpeechRecognitionModule.addListener("end", () => {
      if (!legacy.owns()) return;
      legacy.finish();
      starting.current = false;
      dispatchDraft({ type: "end" });
      setDictating(false);
      setStartingDictation(false);
    });

    const resultListener = ExpoSpeechRecognitionModule.addListener("result", (event) => {
      if (!legacy.owns() || !submission.acceptsResults()) return;
      const transcript = event.results?.[0]?.transcript ?? "";
      if (!transcript.trim()) return;
      dispatchDraft({ type: "segment", transcript, isFinal: event.isFinal === true });
      // Do not stop or submit automatically. The user controls both actions.
    });

    // If the lib supports it, this is worth having:
    const errorListener = ExpoSpeechRecognitionModule.addListener?.("error" as any, (event: any) => {
      if (!legacy.owns()) return;
      legacy.finish();
      console.error("Speech recognition error:", event);
      starting.current = false;
      dispatchDraft({ type: "end" });
      setDictating(false);
      setStartingDictation(false);
    });

    return () => {
      startListener.remove();
      endListener.remove();
      resultListener.remove();
      errorListener?.remove?.();
      appState.remove();
      focusChange.current = () => {};
      abortLegacy();
    };
  }, [dispatchDraft, legacy, submission]);

  if (dictating) {
    return (
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Text accessibilityRole="text" style={{ color: colorScheme.primary, fontWeight: "bold" }}>● Запись</Text>
        <MaterialIconButton testID="stop-dictate-button" icon="stop-circle" size={28}
          color={colorScheme.primary} onPress={stopDictation} />
        {promptText.trim().length > 0 && (
          <MaterialIconButton testID="send-dictated-button" icon="send" size={28}
            color={colorScheme.primary} disabled={!LLM.ready}
            onPress={() => {
              if (scoped.current) {
                if (LLM.ready) scoped.current.send(prompt);
                return;
              }
              // Android may still deliver a final result after stop().
              if (!submission.submit(LLM.ready)) return;
              stopDictation();
              prompt();
            }} />
        )}
      </View>
    );
  }
  if (qaPhase !== "idle") {
    return (
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Text accessibilityRole="text" style={{ color: colorScheme.primary }}>
          {qaPhase === "permission" || qaPhase === "requested" || qaPhase === "accepted"
            ? "Подготовка записи" : "Завершение записи"}
        </Text>
        {qaPhase !== "discarding" && (
          <MaterialIconButton testID="cancel-dictation-button" icon="close" size={28}
            color={colorScheme.primary} onPress={() => scoped.current?.cancel()} />
        )}
      </View>
    );
  }
  if (LLM.ready && LLM.busy) {
    return (
      <MaterialIconButton
        testID="stop-button"
        icon="stop-circle"
        size={28}
        color={colorScheme.onError}
        onPress={LLM.stop}
      />
    );
  }
  else if (promptText.trim().length > 0) {
    return (
      <MaterialIconButton
        testID="send-button"
        icon="send"
        size={28}
        color={colorScheme.primary}
        onPress={prompt}
        disabled={!LLM.ready}
      />
    );
  }

  return (
    <MaterialIconButton
      testID="dictate-button"
      icon="mic"
      size={28}
      color={colorScheme.primary}
      onPress={dictate}
      disabled={startingDictation} 
    />
  );
}

export default PromptButton;
