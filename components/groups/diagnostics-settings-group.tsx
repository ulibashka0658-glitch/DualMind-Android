import LocalTextQaButton from "./local-text-qa-button";
import { useUiLanguage, translateUi } from "@/context/ui-language";
import { useLLM, useSystem } from "@/context";
import { getFieldQaRunner } from "@/context/language-model/chatgpt-plan-field-qa-entry";
import { getLocalTextQaRunner, type LocalTextQaRunner } from "@/context/language-model/chatgpt-plan-text-qa-entry";
import { isExpoLoopbackDiagnosticEnabled } from "@/context/language-model/expo-loopback-availability";
import * as Application from "expo-application";
import { requireOptionalNativeModule } from "expo";
import { runLoopbackCallbackQaCheck, type LoopbackCallbackQaBridge } from "@/context/language-model/loopback-callback-qa-check";
import * as Clipboard from "expo-clipboard";
import * as Device from "expo-device";
import * as Network from "expo-network";
import { getLogs, subscribeLogs } from "@/utilities/logger";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Alert, AppState, Platform, Pressable, Share, StyleSheet, Text, View } from "react-native";
import * as Crypto from "expo-crypto";
import { createControlDispatcher } from "@/utils/dualmind-control-dispatcher";
import { createSingleUseStatusGrant } from "@/utils/dualmind-status-grant";
import { redactDiagnostics } from "@/utils/dualmind-control-protocol";

type VisibleBrowserResult = { shown: boolean; returned: boolean; portClosed: boolean; passed: boolean };
type VisibleBrowserBridge = {
  startVisible(id: string): Promise<boolean>;
  finishVisible(id: string): Promise<VisibleBrowserResult>;
  observeVisible?(id: string): Promise<{ available: boolean; portClosed: boolean; closedOffsetMs: number | null }>;
  cancelVisible(id: string): Promise<void>;
};
let nextVisibleBrowserAttempt = 0;

function performanceSummary(logs: ReturnType<typeof getLogs>) {
  return logs.flatMap(entry => {
    const match = /^\[DualMind performance\] (metadata|load|generate|stop|release) (\{.*\})$/.exec(entry.message);
    if (!match) return [];
    try {
      const value = JSON.parse(match[2]);
      if (!Number.isFinite(value.durationMs) || value.durationMs < 0 || typeof value.success !== "boolean") return [];
      return [{ operation: match[1], durationMs: value.durationMs, success: value.success, time: entry.time }];
    } catch {
      return [];
    }
  }).slice(-20);
}

/**
 * Local-only diagnostic snapshot. No remote telemetry or background upload.
 * Sharing requires a user tap and Android's native share confirmation.
 */
export default function DiagnosticsSettingsGroup({ screenFocused = false }: { screenFocused?: boolean } = {}) {
  const { language } = useUiLanguage();
  const { colorScheme } = useSystem();
  const [busy, setBusy] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const sharing = useRef(false);
  const pendingStatusCheck = useRef<object | null>(null);
  const browserCheckEnabled = Application.applicationId === "com.danemadsen.maid.qa";
  const ledgerCheckEnabled = Platform.OS === "android" && browserCheckEnabled;
  const localTextQa = ledgerCheckEnabled ? getLocalTextQaRunner() : null;
  const fieldQa = ledgerCheckEnabled ? getFieldQaRunner() : null;
  const ledgerPresentation = useRef(0);
  const localBrowserOwner = useRef<object>({});
  const localBrowserFocusGeneration = useRef(0);
  const callbackAbort = useRef<AbortController | null>(null);
  const callbackScreenFocused = useRef(false);
  useLayoutEffect(() => {
    callbackScreenFocused.current = screenFocused;
    if (!screenFocused) callbackAbort.current?.abort();
    return () => {
      callbackScreenFocused.current = false;
      localBrowserFocusGeneration.current++;
      callbackAbort.current?.abort();
    };
  }, [screenFocused]);
  const localBrowser = useRef<{ bridge: VisibleBrowserBridge; id: string } | null>(null);
  const [localBrowserPending, setLocalBrowserPending] = useState(false);
  useEffect(() => () => {
    localBrowserOwner.current = {};
    const attempt = localBrowser.current;
    localBrowser.current = null;
    if (attempt) void attempt.bridge.cancelVisible(attempt.id).catch(() => undefined);
  }, []);
  useLayoutEffect(() => {
    if (!browserCheckEnabled) return;
    const subscription = AppState.addEventListener("change", state => {
      if (state !== "active") {
        pendingStatusCheck.current = null;
        ledgerPresentation.current++;
        callbackAbort.current?.abort();
      }
    });
    return () => {
      pendingStatusCheck.current = null;
      ledgerPresentation.current++;
      callbackAbort.current?.abort();
      subscription.remove();
    };
  }, [browserCheckEnabled]);
  const llm = useLLM();
  const [slowCleanup, setSlowCleanup] = useState(false);
  useEffect(() => {
    if (!llm.busy) {
      setSlowCleanup(false);
      return;
    }
    const started = Date.now();
    const refresh = () => setSlowCleanup(getLogs().some(entry =>
      entry.time >= started && entry.level === "warn" &&
      entry.message.startsWith("DualMind: model cleanup is taking longer")
    ));
    return subscribeLogs(refresh);
  }, [llm.busy]);
  const latestLLM = useRef(llm);
  latestLLM.current = llm;
  const t = (ru: string, en: string) => translateUi(language, ru, en);
  const styles = StyleSheet.create({
    view: { paddingHorizontal: 16, gap: 10 },
    title: { color: colorScheme.onSurface, fontSize: 16, fontWeight: "bold" },
    body: { color: colorScheme.onSurface, fontSize: 13, opacity: 0.8 },
    button: { paddingVertical: 12, paddingHorizontal: 14, borderRadius: 10, backgroundColor: colorScheme.primary },
    buttonText: { color: colorScheme.onPrimary, fontSize: 14, fontWeight: "600", textAlign: "center" },
  });

  const showCopyableResult = (title: string, result: unknown) => {
    const value = JSON.stringify(result, null, 2);
    Alert.alert(title, value, [
      { text: t("Закрыть", "Close"), style: "cancel" },
      { text: t("Поделиться", "Share"), onPress: () => {
        void Share.share({ message: value }).catch(() => {
          Alert.alert(t("Ошибка", "Error"), t("Не удалось поделиться результатом.", "Could not share the result."));
        });
      } },
      { text: t("Скопировать результат", "Copy result"), onPress: async () => {
        try {
          if (await Clipboard.setStringAsync(value)) {
            Alert.alert(t("Скопировано", "Copied"), t("Результат сохранён в буфер обмена.", "Result copied to clipboard."));
            return;
          }
        } catch {
          // A denied or unavailable clipboard must not fall back to external sharing.
        }
        Alert.alert(t("Ошибка", "Error"), t("Не удалось скопировать результат.", "Could not copy the result."));
      } },
    ]);
  };

  const availableModels = () => llm.type === "Llama" && llm.modelFiles ? Object.keys(llm.modelFiles) : (llm.models ?? []);
  const modelStatus = () => ({
    provider: llm.type, ready: llm.ready, busy: llm.busy, imagesSupported: llm.imagesSupported,
    selectedModel: (llm.type === "Llama" ? llm.modelKey : llm.model) ?? null,
    availableModelCount: availableModels().length,
  });
  const runLocalCheck = async () => {
    if (sharing.current) return;
    sharing.current = true;
    setBusy(true);
    try {
      // Only read actions are wired here. Mutation handlers fail closed until their dedicated integration stages.
      const dispatcher = createControlDispatcher({
        status: modelStatus,
        diagnostics: () => ({ modelStatus: modelStatus(), logCount: getLogs().length, performance: performanceSummary(getLogs()), remoteControlConnected: false }),
        models: availableModels,
        tasks: () => [],
        selectModel: () => { throw new Error("Not enabled"); },
        cancelTask: () => { throw new Error("Not enabled"); },
        confirm: async () => false,
      });
      const results = [];
      for (const action of ["status.read", "diagnostics.read", "models.list"]) {
        results.push(await dispatcher({ version: 1, id: Crypto.randomUUID(), action }));
      }
      showCopyableResult(t("Локальная проверка команд", "Local command check"), results);
    } catch {
      Alert.alert(t("Ошибка", "Error"), t("Проверка не выполнена.", "Check failed."));
    } finally {
      sharing.current = false;
      setBusy(false);
    }
  };

  const expoCheckEnabled = isExpoLoopbackDiagnosticEnabled(__DEV__, Application.applicationId);
  const runExpoCheck = async () => {
    if (!expoCheckEnabled || sharing.current) return;
    sharing.current = true;
    setBusy(true);
    try {
      const { runExpoLoopbackDiagnostic } = await import("@/context/language-model/expo-loopback-diagnostic");
      showCopyableResult(t("Проверка локального HTTP", "Local HTTP diagnostic"),
        await runExpoLoopbackDiagnostic());
    } catch {
      Alert.alert(t("Ошибка", "Error"), t("Проверка не выполнена.", "Check failed."));
    } finally {
      sharing.current = false;
      setBusy(false);
    }
  };

  const runProviderCheck = async () => {
    if (!expoCheckEnabled || sharing.current) return;
    sharing.current = true;
    setBusy(true);
    try {
      const { runProviderLoopbackDiagnostic } = await import("@/context/language-model/provider-loopback-diagnostic");
      showCopyableResult(t("Проверка отмены запроса модели", "Model request cancellation diagnostic"),
        await runProviderLoopbackDiagnostic());
    } catch {
      Alert.alert(t("Ошибка", "Error"), t("Проверка не выполнена.", "Check failed."));
    } finally {
      sharing.current = false;
      setBusy(false);
    }
  };

  const runBrowserCheck = async () => {
    if (!browserCheckEnabled || sharing.current) return;
    sharing.current = true;
    setBusy(true);
    try {
      const { runBrowserReturnDiagnostic } = await import("@/context/language-model/browser-return-diagnostic");
      showCopyableResult(t("Проверка возврата из браузера", "Browser return diagnostic"),
        await runBrowserReturnDiagnostic());
    } catch {
      Alert.alert(t("Ошибка", "Error"), t("Проверка не выполнена.", "Check failed."));
    } finally {
      sharing.current = false;
      setBusy(false);
    }
  };

  const runLocalBrowserPortCheck = async () => {
    if (!ledgerCheckEnabled || !callbackScreenFocused.current || sharing.current || AppState.currentState !== "active") return;
    const owner = localBrowserOwner.current;
    const live = () => localBrowserOwner.current === owner;
    // A Custom Tab may background the app. Keep the attempt, but suppress stale alerts.
    const presentation = ledgerPresentation.current;
    const focusGeneration = localBrowserFocusGeneration.current;
    const canPresent = () => live() && callbackScreenFocused.current && AppState.currentState === "active" &&
      localBrowserFocusGeneration.current === focusGeneration && ledgerPresentation.current === presentation;
    sharing.current = true;
    setBusy(true);
    try {
      const current = localBrowser.current;
      if (current) {
        const result = await current.bridge.finishVisible(current.id);
        localBrowser.current = null;
        if (live()) setLocalBrowserPending(false);
        if (canPresent()) {
          const yesNo = (value: boolean) => value ? t("да", "yes") : t("нет", "no");
          Alert.alert(
            result.passed ? t("Проверка пройдена", "Check passed") : t("Проверка не пройдена", "Check did not pass"),
            [
              t("Показ вкладки", "Tab shown") + ": " + yesNo(result.shown),
              t("Тестовый возврат", "Test return") + ": " + yesNo(result.returned),
              t("Порт закрылся", "Port closed") + ": " + yesNo(result.portClosed),
            ].join("\n"),
          );
        }
        return;
      }
      const bridge = requireOptionalNativeModule<VisibleBrowserBridge>("DualMindLoopbackBrowserQA");
      if (!bridge || typeof bridge.startVisible !== "function") throw new Error("Visible browser QA unavailable");
      const id = String(++nextVisibleBrowserAttempt);
      localBrowser.current = { bridge, id };
      const dispatched = await bridge.startVisible(id);
      if (!live()) {
        await bridge.cancelVisible(id);
        return;
      }
      if (!dispatched) {
        localBrowser.current = null;
        if (canPresent()) Alert.alert(t("Проверка недоступна", "Check unavailable"),
          t("Браузер не открыл тестовую вкладку Custom Tabs.", "The browser did not open a Custom Tab."));
        return;
      }
      setLocalBrowserPending(true);
    } catch {
      const attempt = localBrowser.current;
      localBrowser.current = null;
      if (attempt) void attempt.bridge.cancelVisible(attempt.id).catch(() => undefined);
      if (live()) setLocalBrowserPending(false);
      if (canPresent()) Alert.alert(t("Ошибка", "Error"), t("Проверка не выполнена.", "Check failed."));
    } finally {
      if (live()) {
        sharing.current = false;
        setBusy(false);
      }
    }
  };

  const observeLocalBrowserPort = async () => {
    const current = localBrowser.current;
    if (!ledgerCheckEnabled || !localBrowserPending || !current || sharing.current ||
        !callbackScreenFocused.current || AppState.currentState !== "active") return;
    const owner = localBrowserOwner.current;
    const presentation = ledgerPresentation.current;
    const focusGeneration = localBrowserFocusGeneration.current;
    const canPresent = () => localBrowserOwner.current === owner && localBrowser.current === current &&
      localBrowserFocusGeneration.current === focusGeneration && callbackScreenFocused.current && ledgerPresentation.current === presentation && AppState.currentState === "active";
    sharing.current = true;
    setBusy(true);
    try {
      if (typeof current.bridge.observeVisible !== "function") throw new Error("Port snapshot unavailable");
      const snapshot = await current.bridge.observeVisible(current.id);
      if (!canPresent()) return;
      const offset = snapshot?.closedOffsetMs;
      if (snapshot?.available !== true) throw new Error("Port snapshot unavailable");
      const detail = snapshot.portClosed === true && typeof offset === "number" && Number.isFinite(offset)
        ? t("Порт закрыт. Время относительно срока", "Port closed. Time relative to deadline") + ": " + offset.toFixed(3) + " ms"
        : snapshot.portClosed === false && offset === null
          ? t("Закрытие порта пока не зафиксировано.", "Port closure has not been recorded yet.")
          : null;
      if (!detail) throw new Error("Invalid port snapshot");
      Alert.alert(t("Состояние порта QA", "QA port status"), detail);
    } catch {
      if (canPresent()) Alert.alert(t("Состояние порта QA", "QA port status"),
        t("Не удалось прочитать состояние порта.", "Could not read the port status."));
    } finally {
      if (localBrowserOwner.current === owner) {
        sharing.current = false;
        setBusy(false);
      }
    }
  };

  const runCallbackQa = async () => {
    if (!ledgerCheckEnabled || !callbackScreenFocused.current || sharing.current || localBrowser.current ||
        AppState.currentState !== "active") return;
    const owner = localBrowserOwner.current;
    const presentation = ledgerPresentation.current;
    const mounted = () => localBrowserOwner.current === owner;
    const canPresent = () => mounted() && callbackScreenFocused.current &&
      ledgerPresentation.current === presentation && AppState.currentState === "active";
    const abort = new AbortController();
    callbackAbort.current = abort;
    sharing.current = true;
    setBusy(true);
    try {
      const result = await runLoopbackCallbackQaCheck(ledgerCheckEnabled, canPresent,
        () => requireOptionalNativeModule<LoopbackCallbackQaBridge>("DualMindLoopbackBrowserQA"), abort.signal);
      if (!result || abort.signal.aborted || !canPresent()) return;
      const message = result === "passed"
        ? t("Синтетический возврат принят один раз. Вход не выполнялся.", "Synthetic callback received once. No sign-in attempted.")
        : result === "unavailable"
          ? t("Эта QA-сборка не содержит самопроверку.", "This QA build does not include the self-check.")
          : t("Самопроверка не пройдена.", "Self-check failed.");
      Alert.alert(t("Самопроверка локального возврата", "Local callback self-check"), message);
    } finally {
      if (callbackAbort.current === abort) callbackAbort.current = null;
      if (mounted()) {
        sharing.current = false;
        setBusy(false);
      }
    }
  };

  const runLocalTextQa = async (runner: LocalTextQaRunner | null, kind: "text" | "field") => {
    if (!runner || !callbackScreenFocused.current || sharing.current || localBrowser.current ||
        AppState.currentState !== "active") return;
    const owner = localBrowserOwner.current;
    const presentation = ledgerPresentation.current;
    const abort = new AbortController();
    callbackAbort.current = abort;
    const canPresent = () => !abort.signal.aborted && localBrowserOwner.current === owner &&
      callbackScreenFocused.current && ledgerPresentation.current === presentation && AppState.currentState === "active";
    sharing.current = true;
    setBusy(true);
    const field = kind === "field";
    const title = field ? t("Две реплики без сети", "Two turns offline") : t("Локальный текстовый тест", "Local text check");
    try {
      await runner(abort.signal);
      if (canPresent()) Alert.alert(title, field
        ? t("Две тестовые реплики передали контекст. Сеть и аккаунт не использовались.",
          "Two synthetic turns carried context. No network or account was used.")
        : t("Тестовый ответ принят. Вход не выполнялся.", "Synthetic response received. No sign-in attempted."));
    } catch {
      if (canPresent()) Alert.alert(title, field
        ? t("Офлайн-проверка не прошла.", "The offline check failed.")
        : t("Проверка не выполнена. Проверьте локальный стенд.", "Check failed. Verify the local fixture."));
    } finally {
      if (callbackAbort.current === abort) callbackAbort.current = null;
      if (localBrowserOwner.current === owner) {
        sharing.current = false;
        setBusy(false);
      }
    }
  };

  const runLedgerCheck = async () => {
    if (!ledgerCheckEnabled || sharing.current || AppState.currentState !== "active") return;
    const presentation = ledgerPresentation.current;
    const canPresent = () => ledgerPresentation.current === presentation && AppState.currentState === "active";
    sharing.current = true;
    setBusy(true);
    try {
      const { runChatGptLedgerQa } = await import("@/context/language-model/chatgpt-identity-ledger-qa");
      if (!canPresent()) return;
      const result = await runChatGptLedgerQa(Platform.OS, Application.applicationId);
      if (canPresent()) showCopyableResult(t("Проверка хранилища входа", "Sign-in storage check"), result);
    } catch {
      if (canPresent()) Alert.alert(t("Ошибка", "Error"), t("Проверка не выполнена.", "Check failed."));
    } finally {
      sharing.current = false;
      setBusy(false);
    }
  };

  const runConsentCheck = async () => {
    if (sharing.current) return;
    sharing.current = true;
    setBusy(true);
    try {
      let simulated = false;
      // A deliberately isolated fixture: never changes the real model.
      const dispatcher = createControlDispatcher({
        status: modelStatus,
        diagnostics: () => ({ remoteControlConnected: false }),
        models: () => ["local-test-model"],
        tasks: () => [],
        selectModel: () => { simulated = true; },
        cancelTask: () => { throw new Error("Not enabled"); },
        confirm: () => new Promise<boolean>(resolve => {
          Alert.alert(
            t("Подтверждение тестовой команды", "Confirm test command"),
            t("Разрешить имитацию переключения модели? Реальная модель не изменится.", "Allow a simulated model selection? Your real model will not change."),
            [
              { text: t("Отмена", "Cancel"), style: "cancel", onPress: () => resolve(false) },
              { text: t("Разрешить", "Allow"), onPress: () => resolve(true) },
            ],
            { cancelable: true, onDismiss: () => resolve(false) },
          );
        }),
      });
      const result = await dispatcher({ version: 1, id: Crypto.randomUUID(), action: "models.select", params: { modelId: "local-test-model" } });
      showCopyableResult(t("Результат теста", "Test result"), { ...result, simulated });
    } catch {
      Alert.alert(t("Ошибка", "Error"), t("Проверка не выполнена.", "Check failed."));
    } finally {
      sharing.current = false;
      setBusy(false);
    }
  };

  const runStatusGrantCheck = () => {
    if (!browserCheckEnabled || sharing.current || pendingStatusCheck.current ||
        AppState.currentState === "background" || AppState.currentState === "inactive") return;
    const pending = {};
    pendingStatusCheck.current = pending;
    const settle = (approved: boolean) => {
      if (pendingStatusCheck.current !== pending) return;
      pendingStatusCheck.current = null;
      if (!approved) return;

      // This peer and readiness value are synthetic. No network or app state is read.
      const peer = {};
      const grant = createSingleUseStatusGrant(peer, () => performance.now(), 1_000);
      const session = grant.open(peer, () => true);
      const frame = Uint8Array.from(
        '{"version":1,"id":"qa-status-01","action":"status.read"}',
        character => character.charCodeAt(0),
      );
      const result = session?.receive([frame]);
      session?.close();
      const afterClose = session?.receive([frame]);
      const reopen = grant.open(peer, () => true);
      const passed = result?.ok === true && result.data.ready === true &&
        afterClose?.ok === false && afterClose.error === "access_denied" && reopen === null;
      Alert.alert(
        t("Локальная проверка доступа", "Local status access check"),
        passed
          ? t("Тестовый статус прочитан. После закрытия доступ отклонён.", "Synthetic status read. Access denied after close.")
          : t("Проверка не пройдена.", "Check failed."),
      );
    };
    try {
      Alert.alert(
        t("Подтвердить локальный тест", "Confirm local test"),
        t("Прочитать только тестовый статус? Сеть не используется.", "Read synthetic status only? No network is used."),
        [
          { text: t("Отмена", "Cancel"), style: "cancel", onPress: () => settle(false) },
          { text: t("Разрешить", "Allow"), onPress: () => settle(true) },
        ],
        { cancelable: true, onDismiss: () => settle(false) },
      );
    } catch {
      // If the dialog cannot open, the callback must no longer authorize this check.
      settle(false);
    }
  };

  const selectRealModel = async (modelId: string) => {
    if (sharing.current || latestLLM.current.busy) return;
    sharing.current = true;
    setBusy(true);
    const provider = latestLLM.current.type;
    const currentModels = () => {
      const current = latestLLM.current;
      if (current.type !== provider || current.busy) return [];
      return current.type === "Llama" && current.modelFiles ? Object.keys(current.modelFiles) : (current.models ?? []);
    };
    try {
      const dispatcher = createControlDispatcher({
        status: modelStatus,
        diagnostics: modelStatus,
        models: currentModels,
        tasks: () => [],
        selectModel: id => {
          const current = latestLLM.current;
          if (!currentModels().includes(id)) throw new Error("Model unavailable");
          const setter = current.type === "Llama" ? current.setModelKey : current.setModel;
          if (!setter) throw new Error("Selection unavailable");
          setter(id);
        },
        cancelTask: () => { throw new Error("Not enabled"); },
        confirm: () => new Promise<boolean>(resolve => Alert.alert(
          t("Переключение модели", "Switch model"),
          t("Выбрать модель: ", "Select model: ") + modelId,
          [
            { text: t("Отмена", "Cancel"), style: "cancel", onPress: () => resolve(false) },
            { text: t("Разрешить", "Allow"), onPress: () => resolve(true) },
          ],
          { cancelable: true, onDismiss: () => resolve(false) },
        )),
      });
      const result = await dispatcher({ version: 1, id: Crypto.randomUUID(), action: "models.select", params: { modelId } });
      showCopyableResult(t("Результат команды", "Command result"), result);
    } finally {
      sharing.current = false;
      setBusy(false);
    }
  };

  const runModelLifecycle = async (action: "stop" | "unload") => {
    if (sharing.current) return;
    const initial = latestLLM.current;
    if (action === "unload" && (initial.type !== "Llama" || initial.busy || !initial.modelKey)) return;
    if (action === "stop" && (!initial.busy || !initial.ready)) return;
    sharing.current = true;
    setBusy(true);
    try {
      const checkedModel = () => {
        const current = latestLLM.current;
        if (current.type !== initial.type || current.modelKey !== initial.modelKey || current.model !== initial.model) {
          throw new Error("Model changed");
        }
        return current;
      };
      const dispatcher = createControlDispatcher({
        status: modelStatus,
        diagnostics: modelStatus,
        models: availableModels,
        tasks: () => [],
        selectModel: () => { throw new Error("Not enabled"); },
        cancelTask: () => { throw new Error("Not enabled"); },
        stopModel: async () => {
          const current = checkedModel();
          if (!current.busy || !current.ready) throw new Error("No active ready model");
          await current.stop();
        },
        unloadModel: () => {
          const current = checkedModel();
          if (current.type !== "Llama" || current.busy || !current.modelKey || !current.setModelKey) {
            throw new Error("Unload unavailable");
          }
          current.setModelKey(undefined);
        },
        confirm: () => new Promise<boolean>(resolve => Alert.alert(
          t("Подтверждение", "Confirmation"),
          action === "stop" ? t("Остановить генерацию?", "Stop generation?") : t("Выгрузить модель из памяти? Файл сохранится.", "Unload model from memory? The file will be kept."),
          [
            { text: t("Отмена", "Cancel"), style: "cancel", onPress: () => resolve(false) },
            { text: t("Разрешить", "Allow"), onPress: () => resolve(true) },
          ],
          { cancelable: true, onDismiss: () => resolve(false) },
        )),
      });
      const result = await dispatcher({
        version: 1, id: Crypto.randomUUID(),
        action: action === "stop" ? "models.stop" : "models.unload",
      });
      showCopyableResult(t("Результат команды", "Command result"), result);
    } catch {
      Alert.alert(t("Ошибка", "Error"), t("Не удалось выполнить действие.", "Action failed."));
    } finally {
      sharing.current = false;
      setBusy(false);
    }
  };

  const shareDiagnostics = async () => {
    if (sharing.current) return;
    sharing.current = true;
    setBusy(true);
    try {
      const network = await Network.getNetworkStateAsync().catch(() => null);
      const logs = getLogs();
      const snapshot = redactDiagnostics({
        schema: "dualmind-diagnostics-v2",
        timestamp: new Date().toISOString(),
        application: {
          id: Application.applicationId ?? "unknown",
          version: Application.nativeApplicationVersion ?? "unknown",
          build: Application.nativeBuildVersion ?? "unknown",
        },
        device: {
          osName: Device.osName ?? "unknown",
          osVersion: Device.osVersion ?? "unknown",
          modelName: Device.modelName ?? "unknown",
          totalMemoryBytes: Device.totalMemory ?? null,
        },
        interfaceLanguage: language,
        modelStatus: modelStatus(),
        network: network ? { type: network.type, connected: network.isConnected ?? null, internetReachable: network.isInternetReachable ?? null } : null,
        performance: performanceSummary(logs),
        logSummary: { total: logs.length, warnings: logs.filter(e => e.level === "warn").length, errors: logs.filter(e => e.level === "error").length },
        remoteControlConnected: false,
      });
      await Share.share({ message: JSON.stringify(snapshot, null, 2), title: "DualMind diagnostics" });
    } catch {
      Alert.alert(t("Ошибка", "Error"), t("Не удалось открыть отправку диагностики.", "Could not open diagnostic sharing."));
    } finally {
      sharing.current = false;
      setBusy(false);
    }
  };

  return (
    <View style={styles.view}>
      <Pressable testID="dualmind-diagnostics-toggle" accessibilityRole="button" accessibilityState={{ expanded }} onPress={() => {
        pendingStatusCheck.current = null;
        ledgerPresentation.current++;
        if (expanded) callbackAbort.current?.abort();
        setExpanded(value => !value);
      }} style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingVertical: 8 }}>
        <Text style={styles.title}>{t("Диагностика и подключение", "Diagnostics and connection")}</Text>
        <Text style={styles.body}>{expanded ? t("Свернуть", "Collapse") : t("Развернуть", "Expand")}</Text>
      </Pressable>
      <Text style={styles.body}>{t("Удалённое управление: не подключено. Диагностика остаётся на устройстве, пока вы сами не решите поделиться ею.", "Remote control: not connected. Diagnostics stay on your device unless you choose to share them.")}</Text>
      <Text style={styles.body}>{t("Источник модели", "Model provider")}: {llm.type} · {llm.busy ? t("занят", "busy") : llm.ready ? t("готов", "ready") : t("не готов", "not ready")}</Text>
      {llm.busy && slowCleanup && (
        <Text accessibilityLiveRegion="polite" style={styles.body}>
          {t("Выгрузка модели затянулась. Дождитесь освобождения ресурсов. Если приложение не отвечает, перезапустите его.", "Model cleanup is taking longer than expected. Wait for resources to be released. If the app is unresponsive, restart it.")}
        </Text>
      )}
      {expanded && (
        <>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("Поделиться диагностикой", "Share diagnostics")}
            disabled={busy}
            onPress={shareDiagnostics}
            style={styles.button}
          >
            <Text style={styles.buttonText}>{t("Поделиться сведениями об устройстве", "Share device diagnostics")}</Text>
          </Pressable>
          <Pressable accessibilityRole="button" disabled={busy} onPress={runLocalCheck} style={styles.button}>
            <Text style={styles.buttonText}>{t("Проверить локальные команды", "Check local commands")}</Text>
          </Pressable>
          {expoCheckEnabled && (
            <Pressable accessibilityRole="button" disabled={busy} onPress={runExpoCheck} style={styles.button}>
              <Text style={styles.buttonText}>{t("Тест отмены локального HTTP", "Test local HTTP cancellation")}</Text>
            </Pressable>
          )}
          {expoCheckEnabled && (
            <Pressable accessibilityRole="button" disabled={busy} onPress={runProviderCheck} style={styles.button}>
              <Text style={styles.buttonText}>{t("Тест отмены запроса модели", "Test model request cancellation")}</Text>
            </Pressable>
          )}
          {browserCheckEnabled && (
            <Pressable accessibilityRole="button" disabled={busy} onPress={runBrowserCheck} style={styles.button}>
              <Text style={styles.buttonText}>{t("Тест возврата из браузера", "Test browser return")}</Text>
            </Pressable>
          )}
          {browserCheckEnabled && (
            <Pressable accessibilityRole="button" disabled={busy} onPress={runStatusGrantCheck} style={styles.button}>
              <Text style={styles.buttonText}>{t("Проверить локальное разрешение", "Check local status permission")}</Text>
            </Pressable>
          )}
          {ledgerCheckEnabled && (
            <Pressable testID={localBrowserPending ? "dualmind-browser-qa-result" : "dualmind-browser-qa-open"}
              accessibilityRole="button" disabled={busy} onPress={runLocalBrowserPortCheck} style={styles.button}>
              <Text style={styles.buttonText}>{localBrowserPending
                ? t("Проверить возврат и закрыть тест", "Check return and close test")
                : t("Открыть локальный тест в браузере", "Open local test in browser")}</Text>
            </Pressable>
          )}
          {ledgerCheckEnabled && localBrowserPending && (
            <Pressable testID="dualmind-browser-qa-observe" accessibilityRole="button" disabled={busy}
              onPress={observeLocalBrowserPort} style={styles.button}>
              <Text style={styles.buttonText}>{t("Посмотреть состояние порта без завершения", "View port status without finishing")}</Text>
            </Pressable>
          )}
          {ledgerCheckEnabled && (
            <Pressable accessibilityRole="button" disabled={busy || localBrowserPending} onPress={runCallbackQa} style={styles.button}>
              <Text style={styles.buttonText}>{t("Самопроверка локального возврата", "Local callback self-check")}</Text>
            </Pressable>
          )}
          {localTextQa && (
            <LocalTextQaButton
              label={t("Локальный текстовый тест", "Local text check")}
              disabled={busy || localBrowserPending}
              onPress={() => runLocalTextQa(localTextQa, "text")}
              buttonStyle={styles.button}
              labelStyle={styles.buttonText}
            />
          )}
          {fieldQa && (
            <Pressable testID="dualmind-field-two-turns" accessibilityRole="button" disabled={busy || localBrowserPending}
              onPress={() => void runLocalTextQa(fieldQa, "field")} style={styles.button}>
              <Text style={styles.buttonText}>{t("Две реплики без сети", "Two turns offline")}</Text>
            </Pressable>
          )}
          {ledgerCheckEnabled && (
            <Pressable accessibilityRole="button" disabled={busy} onPress={runLedgerCheck} style={styles.button}>
              <Text style={styles.buttonText}>{t("Тест хранилища входа без аккаунта", "Test sign-in storage without an account")}</Text>
            </Pressable>
          )}
          <Pressable accessibilityRole="button" disabled={busy} onPress={runConsentCheck} style={styles.button}>
            <Text style={styles.buttonText}>{t("Проверить подтверждение команд", "Check command confirmation")}</Text>
          </Pressable>
          {llm.busy && llm.ready && (
            <Pressable accessibilityRole="button" disabled={busy} onPress={() => runModelLifecycle("stop")} style={styles.button}>
              <Text style={styles.buttonText}>{t("Запросить остановку генерации", "Request generation stop")}</Text>
            </Pressable>
          )}
          {llm.type === "Llama" && !!llm.modelKey && (
            <Pressable accessibilityRole="button" disabled={busy || llm.busy} onPress={() => runModelLifecycle("unload")} style={styles.button}>
              <Text style={styles.buttonText}>{t("Выгрузить модель", "Unload model")}</Text>
            </Pressable>
          )}
          {availableModels().map(id => (
            <Pressable key={id} accessibilityRole="button" disabled={busy || llm.busy} onPress={() => selectRealModel(id)} style={styles.button}>
              <Text style={styles.buttonText}>{t("Выбрать модель: ", "Select model: ")}{id}</Text>
            </Pressable>
          ))}
        </>
      )}
    </View>
  );
}
