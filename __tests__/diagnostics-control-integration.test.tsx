import React from "react";
import { Alert, AppState, Linking, Platform, Share, type AppStateStatus } from "react-native";
import * as Clipboard from "expo-clipboard";
import { act, fireEvent, render, waitFor } from "@testing-library/react-native";
import DiagnosticsSettingsGroup from "../components/groups/diagnostics-settings-group";
import { runLoopbackCallbackQaCheck } from "@/context/language-model/loopback-callback-qa-check";

jest.mock("@/context/language-model/loopback-callback-qa-check", () => ({
  runLoopbackCallbackQaCheck: jest.fn(),
}));

let mockBrowserQaBridge: object | null = null;
jest.mock("expo-modules-core", () => {
  const actual = jest.requireActual("expo-modules-core");
  return {
    ...actual,
    requireOptionalNativeModule: (name: string) => name === "DualMindLoopbackBrowserQA"
      ? mockBrowserQaBridge
      : actual.requireOptionalNativeModule(name),
  };
});

let mockTextQaAvailable = false;
const mockRunTextQa = jest.fn<Promise<void>, [AbortSignal]>();
jest.mock("@/context/language-model/chatgpt-plan-text-qa-entry", () => ({
  getLocalTextQaRunner: () => mockTextQaAvailable ? mockRunTextQa : null,
}));

let mockFieldQaAvailable = false;
const mockRunFieldQa = jest.fn<Promise<void>, [AbortSignal]>();
jest.mock("@/context/language-model/chatgpt-plan-field-qa-entry", () => ({
  getFieldQaRunner: () => mockFieldQaAvailable ? mockRunFieldQa : null,
}));

const mockSetModel = jest.fn();
const mockStop = jest.fn(async () => {});
let mockBusy = false;
let mockModelKey: string | undefined = "actual-model";
jest.mock("@/context", () => ({
  useSystem: () => ({ colorScheme: { onSurface: "#ffffff", primary: "#222222", onPrimary: "#ffffff" } }),
  useLLM: () => ({ type: "Llama", ready: true, busy: mockBusy, imagesSupported: false, modelKey: mockModelKey, modelFiles: { "actual-model": "mock-file" }, setModelKey: mockSetModel, stop: mockStop }),
}));
jest.mock("@/context/ui-language", () => ({
  useUiLanguage: () => ({ language: "en" }),
  translateUi: (_language: string, _ru: string, en: string) => en,
}));
let mockApplicationId: string | undefined;
jest.mock("expo-application", () => ({ get applicationId() { return mockApplicationId; } }));
jest.mock("expo-clipboard", () => ({ setStringAsync: jest.fn() }));
jest.mock("expo-device", () => ({}));
jest.mock("expo-network", () => ({ getNetworkStateAsync: jest.fn() }));
jest.mock("expo-crypto", () => ({ randomUUID: jest.fn(() => "local-command-" + Math.random().toString(36).slice(2)) }));
jest.mock("@/utilities/logger", () => ({
  getLogs: () => [],
  subscribeLogs: () => () => {},
}));

afterEach(() => { jest.restoreAllMocks(); mockSetModel.mockClear(); mockStop.mockClear(); mockBusy = false; mockModelKey = "actual-model"; mockApplicationId = undefined; mockTextQaAvailable = false; mockRunTextQa.mockReset(); mockFieldQaAvailable = false; mockRunFieldQa.mockReset(); });

test.each(["allow", "cancel", "dismiss"] as const)("consent UI: %s", async choice => {
  const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
  const screen = render(<DiagnosticsSettingsGroup />);
  fireEvent.press(screen.getByText("Expand"));
  fireEvent.press(screen.getByText("Check command confirmation"));
  await waitFor(() => expect(alert).toHaveBeenCalledTimes(1));
  const [, , buttons, options] = alert.mock.calls[0];
  await act(async () => {
    if (choice === "dismiss") options?.onDismiss?.();
    else buttons?.find(b => b.text === (choice === "allow" ? "Allow" : "Cancel"))?.onPress?.();
  });
  await waitFor(() => expect(alert).toHaveBeenCalledTimes(2));
  const report = JSON.parse(alert.mock.calls[1][1] ?? "{}");
  expect(report.ok).toBe(choice === "allow");
  expect(report.simulated).toBe(choice === "allow");
  if (choice !== "allow") expect(report.error).toBe("user_denied");
  expect(mockSetModel).not.toHaveBeenCalled();
});

test("local read commands return current model state and list", async () => {
  const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
  const screen = render(<DiagnosticsSettingsGroup />);
  fireEvent.press(screen.getByText("Expand"));
  fireEvent.press(screen.getByText("Check local commands"));
  await waitFor(() => expect(alert).toHaveBeenCalledTimes(1));
  const report = JSON.parse(alert.mock.calls[0][1] ?? "[]");
  expect(report).toHaveLength(3);
  expect(report.every((entry: {ok: boolean}) => entry.ok)).toBe(true);
  expect(report[0].data).toMatchObject({ provider: "Llama", ready: true });
  expect(report[2].data).toEqual(["actual-model"]);
  expect(mockSetModel).not.toHaveBeenCalled();
});

test.each(["Allow", "Cancel"] as const)("unload consent: %s", async choice => {
  const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
  const screen = render(<DiagnosticsSettingsGroup />);
  fireEvent.press(screen.getByText("Expand"));
  fireEvent.press(screen.getByText("Unload model"));
  await act(async () => {
    alert.mock.calls[0][2]?.find(b => b.text === choice)?.onPress?.();
  });
  await waitFor(() => expect(alert).toHaveBeenCalledTimes(2));
  expect(JSON.parse(alert.mock.calls[1][1] ?? "{}").ok).toBe(choice === "Allow");
  if (choice === "Allow") expect(mockSetModel).toHaveBeenCalledWith(undefined);
  else expect(mockSetModel).not.toHaveBeenCalled();
  expect(mockStop).not.toHaveBeenCalled();
});

test.each(["Allow", "Cancel"] as const)("stop consent: %s", async choice => {
  mockBusy = true;
  const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
  const screen = render(<DiagnosticsSettingsGroup />);
  fireEvent.press(screen.getByText("Expand"));
  fireEvent.press(screen.getByText("Request generation stop"));
  await act(async () => {
    alert.mock.calls[0][2]?.find(b => b.text === choice)?.onPress?.();
  });
  await waitFor(() => expect(alert).toHaveBeenCalledTimes(2));
  expect(JSON.parse(alert.mock.calls[1][1] ?? "{}").ok).toBe(choice === "Allow");
  expect(mockStop).toHaveBeenCalledTimes(choice === "Allow" ? 1 : 0);
  expect(mockSetModel).not.toHaveBeenCalled();
});

test("unload rejects model changed during confirmation", async () => {
  const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
  const screen = render(<DiagnosticsSettingsGroup />);
  fireEvent.press(screen.getByText("Expand"));
  fireEvent.press(screen.getByText("Unload model"));
  mockModelKey = "other-model";
  screen.rerender(<DiagnosticsSettingsGroup />);
  await act(async () => {
    alert.mock.calls[0][2]?.find(b => b.text === "Allow")?.onPress?.();
  });
  await waitFor(() => expect(alert).toHaveBeenCalledTimes(2));
  expect(JSON.parse(alert.mock.calls[1][1] ?? "{}")).toMatchObject({ ok: false, error: "command_failed" });
  expect(mockSetModel).not.toHaveBeenCalled();
});

test("diagnostic controls are collapsed initially and can be toggled", () => {
  const screen = render(<DiagnosticsSettingsGroup />);
  expect(screen.queryByText("Check local commands")).toBeNull();
  fireEvent.press(screen.getByText("Expand"));
  expect(screen.getByText("Check local commands")).toBeTruthy();
  fireEvent.press(screen.getByText("Collapse"));
  expect(screen.queryByText("Check local commands")).toBeNull();
});


test.each(["copied", "refused", "rejected"] as const)("copy diagnostic result: %s", async outcome => {
  const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
  const share = jest.spyOn(Share, "share").mockResolvedValue({ action: Share.sharedAction });
  const clipboard = jest.mocked(Clipboard.setStringAsync);
  clipboard.mockReset();
  if (outcome === "rejected") clipboard.mockRejectedValueOnce(new Error("clipboard unavailable"));
  else clipboard.mockResolvedValueOnce(outcome === "copied");

  const screen = render(<DiagnosticsSettingsGroup />);
  fireEvent.press(screen.getByText("Expand"));
  fireEvent.press(screen.getByText("Check local commands"));
  await waitFor(() => expect(alert).toHaveBeenCalledTimes(1));
  const [, message, buttons] = alert.mock.calls[0];
  expect(clipboard).not.toHaveBeenCalled();
  expect(share).not.toHaveBeenCalled();

  const copy = buttons?.find(b => b.text === "Copy result");
  expect(copy?.onPress).toBeDefined();
  await act(async () => { await copy?.onPress?.(); });
  expect(clipboard).toHaveBeenCalledTimes(1);
  expect(clipboard).toHaveBeenCalledWith(message);
  expect(share).not.toHaveBeenCalled();
  expect(alert.mock.calls[1][0]).toBe(outcome === "copied" ? "Copied" : "Error");
});

test("local status permission check is unavailable in the standard package", () => {
  mockApplicationId = "com.danemadsen.maid";
  const screen = render(<DiagnosticsSettingsGroup />);
  fireEvent.press(screen.getByText("Expand"));
  expect(screen.queryByText("Check local status permission")).toBeNull();
});

test.each(["allow", "cancel", "dismiss", "unmount", "collapse"] as const)("QA status permission: %s", async choice => {
  mockApplicationId = "com.danemadsen.maid.qa";
  const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
  const screen = render(<DiagnosticsSettingsGroup />);
  fireEvent.press(screen.getByText("Expand"));
  fireEvent.press(screen.getByText("Check local status permission"));
  expect(alert).toHaveBeenCalledTimes(1);
  const [, , buttons, options] = alert.mock.calls[0];
  const allow = buttons?.find(b => b.text === "Allow")?.onPress;
  if (choice === "unmount") screen.unmount();
  await act(async () => {
    if (choice === "cancel") buttons?.find(b => b.text === "Cancel")?.onPress?.();
    if (choice === "dismiss") options?.onDismiss?.();
    if (choice === "collapse") fireEvent.press(screen.getByText("Collapse"));
    allow?.(); // only a current, unsettled confirmation can run the test
    allow?.(); // duplicate Android callback cannot issue a second grant
  });
  expect(alert).toHaveBeenCalledTimes(choice === "allow" ? 2 : 1);
  if (choice === "allow") expect(alert.mock.calls[1][1]).toBe("Synthetic status read. Access denied after close.");
  expect(mockSetModel).not.toHaveBeenCalled();
  expect(mockStop).not.toHaveBeenCalled();
});

test("QA status confirmation is canceled when the app leaves the foreground", () => {
  mockApplicationId = "com.danemadsen.maid.qa";
  let stateChange: ((state: AppStateStatus) => void) | undefined;
  jest.spyOn(AppState, "addEventListener").mockImplementation((_type, listener) => {
    stateChange = listener;
    return { remove: jest.fn() };
  });
  const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
  const screen = render(<DiagnosticsSettingsGroup />);
  fireEvent.press(screen.getByText("Expand"));
  fireEvent.press(screen.getByText("Check local status permission"));
  expect(stateChange).toBeDefined();
  stateChange?.("background");
  alert.mock.calls[0][2]?.find(b => b.text === "Allow")?.onPress?.();
  expect(alert).toHaveBeenCalledTimes(1);
});

test("a dialog failure releases the QA check and a stale callback cannot cancel a newer one", () => {
  mockApplicationId = "com.danemadsen.maid.qa";
  const alert = jest.spyOn(Alert, "alert")
    .mockImplementationOnce(() => { throw new Error("synthetic dialog failure"); })
    .mockImplementation(() => {});
  const screen = render(<DiagnosticsSettingsGroup />);
  fireEvent.press(screen.getByText("Expand"));
  const button = screen.getByText("Check local status permission");
  fireEvent.press(button);
  fireEvent.press(button);
  expect(alert).toHaveBeenCalledTimes(2);
  alert.mock.calls[0][2]?.find(b => b.text === "Allow")?.onPress?.();
  alert.mock.calls[0][3]?.onDismiss?.();
  expect(alert).toHaveBeenCalledTimes(2);
  alert.mock.calls[1][2]?.find(b => b.text === "Allow")?.onPress?.();
  expect(alert.mock.calls[2][1]).toBe("Synthetic status read. Access denied after close.");
});

test("route blur cancels and refocus allows a fresh callback check without unmounting", async () => {
  mockApplicationId = "com.danemadsen.maid.qa";
  jest.replaceProperty(Platform, "OS", "android");
  // The Jest native shim exposes a function as currentState; replaceProperty refuses it.
  const currentState = Object.getOwnPropertyDescriptor(AppState, "currentState");
  Object.defineProperty(AppState, "currentState", { configurable: true, value: "active" });
  try {
    const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    const run = jest.mocked(runLoopbackCallbackQaCheck);
    let deliver!: (value: "passed") => void;
    run.mockImplementationOnce(() => new Promise(resolve => { deliver = resolve; }));
    const screen = render(<DiagnosticsSettingsGroup screenFocused />);
    fireEvent.press(screen.getByText("Expand"));
    fireEvent.press(screen.getByText("Local callback self-check"));
    expect(run).toHaveBeenCalledTimes(1);
    const signal = run.mock.calls[0][3];
    expect(signal.aborted).toBe(false);
    screen.rerender(<DiagnosticsSettingsGroup screenFocused={false} />);
    expect(signal.aborted).toBe(true);
    await act(async () => { deliver("passed"); });
    expect(alert).not.toHaveBeenCalled();
    fireEvent.press(screen.getByText("Local callback self-check"));
    expect(run).toHaveBeenCalledTimes(1);

    screen.rerender(<DiagnosticsSettingsGroup screenFocused />);
    run.mockResolvedValueOnce("passed");
    fireEvent.press(screen.getByText("Local callback self-check"));
    await waitFor(() => expect(alert).toHaveBeenCalledTimes(1));
    expect(run).toHaveBeenCalledTimes(2);
    const freshSignal = run.mock.calls[1][3];
    expect(freshSignal).not.toBe(signal);
    expect(freshSignal.aborted).toBe(false);
  } finally {
    if (currentState) Object.defineProperty(AppState, "currentState", currentState);
    else Reflect.deleteProperty(AppState, "currentState");
  }
});

test.each([
  ["com.danemadsen.maid", true],
  ["com.danemadsen.maid.qa", false],
])("local text check needs QA package and staged runner (%s, %s)", (packageId, available) => {
  mockApplicationId = packageId;
  mockTextQaAvailable = available;
  jest.replaceProperty(Platform, "OS", "android");
  const screen = render(<DiagnosticsSettingsGroup screenFocused />);
  fireEvent.press(screen.getByText("Expand"));
  expect(screen.queryByText("Local text check")).toBeNull();
  expect(mockRunTextQa).not.toHaveBeenCalled();
});

test.each(["blur", "background", "collapse"] as const)("local text QA suppresses a late result on %s", async trigger => {
  mockApplicationId = "com.danemadsen.maid.qa";
  mockTextQaAvailable = true;
  jest.replaceProperty(Platform, "OS", "android");
  const currentState = Object.getOwnPropertyDescriptor(AppState, "currentState");
  Object.defineProperty(AppState, "currentState", { configurable: true, value: "active" });
  try {
    let stateChange: ((state: AppStateStatus) => void) | undefined;
    jest.spyOn(AppState, "addEventListener").mockImplementation((_type, listener) => {
      stateChange = listener;
      return { remove: jest.fn() };
    });
    let deliver!: () => void;
    mockRunTextQa.mockImplementationOnce(() => new Promise(resolve => { deliver = resolve; }));
    const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    const screen = render(<DiagnosticsSettingsGroup screenFocused />);
    fireEvent.press(screen.getByTestId("dualmind-diagnostics-toggle"));
    const textButton = () => screen.getByTestId("dualmind-local-text-check");
    expect(textButton()).toBeEnabled();
    fireEvent.press(textButton());
    expect(textButton()).toBeDisabled();
    fireEvent.press(textButton());
    expect(mockRunTextQa).toHaveBeenCalledTimes(1);
    const signal = mockRunTextQa.mock.calls[0][0];

    if (trigger === "blur") screen.rerender(<DiagnosticsSettingsGroup screenFocused={false} />);
    if (trigger === "background") stateChange?.("background");
    if (trigger === "collapse") fireEvent.press(screen.getByText("Collapse"));
    expect(signal.aborted).toBe(true);
    await act(async () => { deliver(); });
    expect(alert).not.toHaveBeenCalled();

    if (trigger === "blur") screen.rerender(<DiagnosticsSettingsGroup screenFocused />);
    if (trigger === "collapse") fireEvent.press(screen.getByText("Expand"));
    mockRunTextQa.mockResolvedValueOnce(undefined);
    fireEvent.press(screen.getByText("Local text check"));
    await waitFor(() => expect(alert).toHaveBeenCalledWith(
      "Local text check", "Synthetic response received. No sign-in attempted."));
    expect(mockRunTextQa).toHaveBeenCalledTimes(2);
    expect(mockRunTextQa.mock.calls[1][0]).not.toBe(signal);
  } finally {
    if (currentState) Object.defineProperty(AppState, "currentState", currentState);
    else Reflect.deleteProperty(AppState, "currentState");
  }
});

test.each(["ordinary APK", "QA without field staging"] as const)("offline field button is hidden in %s", variant => {
  mockApplicationId = variant === "ordinary APK" ? "com.danemadsen.maid" : "com.danemadsen.maid.qa";
  mockFieldQaAvailable = variant === "ordinary APK";
  jest.replaceProperty(Platform, "OS", "android");
  const screen = render(<DiagnosticsSettingsGroup screenFocused />);
  fireEvent.press(screen.getByText("Expand"));
  expect(screen.queryByText("Two turns offline")).toBeNull();
  expect(mockRunFieldQa).not.toHaveBeenCalled();
});

test("field QA runs only after a tap and reports synthetic success", async () => {
  mockApplicationId = "com.danemadsen.maid.qa";
  mockFieldQaAvailable = true;
  jest.replaceProperty(Platform, "OS", "android");
  const currentState = Object.getOwnPropertyDescriptor(AppState, "currentState");
  Object.defineProperty(AppState, "currentState", { configurable: true, value: "active" });
  try {
    const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    mockRunFieldQa.mockResolvedValueOnce(undefined);
    const screen = render(<DiagnosticsSettingsGroup screenFocused />);
    fireEvent.press(screen.getByText("Expand"));
    expect(mockRunFieldQa).not.toHaveBeenCalled();
    fireEvent.press(screen.getByText("Two turns offline"));
    await waitFor(() => expect(alert).toHaveBeenCalledWith(
      "Two turns offline", "Two synthetic turns carried context. No network or account was used."));
    expect(mockRunFieldQa).toHaveBeenCalledTimes(1);
    expect(mockRunTextQa).not.toHaveBeenCalled();
  } finally {
    if (currentState) Object.defineProperty(AppState, "currentState", currentState);
    else Reflect.deleteProperty(AppState, "currentState");
  }
});

test("field QA cancels on route blur and only a fresh press may display success", async () => {
  mockApplicationId = "com.danemadsen.maid.qa";
  mockFieldQaAvailable = true;
  jest.replaceProperty(Platform, "OS", "android");
  const currentState = Object.getOwnPropertyDescriptor(AppState, "currentState");
  Object.defineProperty(AppState, "currentState", { configurable: true, value: "active" });
  try {
    const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    const browser = jest.spyOn(Linking, "openURL").mockResolvedValue(undefined);
    let release!: () => void;
    mockRunFieldQa.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
    const screen = render(<DiagnosticsSettingsGroup screenFocused />);
    fireEvent.press(screen.getByTestId("dualmind-diagnostics-toggle"));
    const field = () => screen.getByTestId("dualmind-field-two-turns");
    expect(mockRunFieldQa).not.toHaveBeenCalled();
    fireEvent.press(field());
    expect(mockRunFieldQa).toHaveBeenCalledTimes(1);
    expect(field()).toBeDisabled();
    const first = mockRunFieldQa.mock.calls[0][0];

    screen.rerender(<DiagnosticsSettingsGroup screenFocused={false} />);
    expect(first.aborted).toBe(true);
    screen.rerender(<DiagnosticsSettingsGroup screenFocused />);
    fireEvent.press(field());
    expect(mockRunFieldQa).toHaveBeenCalledTimes(1);
    await act(async () => { release(); });
    expect(alert).not.toHaveBeenCalled();

    expect(field()).toBeEnabled();
    mockRunFieldQa.mockResolvedValueOnce(undefined);
    fireEvent.press(field());
    await waitFor(() => expect(alert).toHaveBeenCalledWith(
      "Two turns offline", "Two synthetic turns carried context. No network or account was used."));
    expect(alert).toHaveBeenCalledTimes(1);
    expect(mockRunFieldQa).toHaveBeenCalledTimes(2);
    expect(mockRunFieldQa.mock.calls[1][0]).not.toBe(first);
    expect(browser).not.toHaveBeenCalled();
    expect(mockRunTextQa).not.toHaveBeenCalled();
  } finally {
    if (currentState) Object.defineProperty(AppState, "currentState", currentState);
    else Reflect.deleteProperty(AppState, "currentState");
  }
});

test.each(["focused", "blur", "blur-refocus"] as const)("browser QA observes without finishing (%s)", async mode => {
  mockApplicationId = "com.danemadsen.maid.qa";
  jest.replaceProperty(Platform, "OS", "android");
  const currentState = Object.getOwnPropertyDescriptor(AppState, "currentState");
  Object.defineProperty(AppState, "currentState", { configurable: true, value: "active" });
  try {
    const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    type Snapshot = { available: boolean; portClosed: boolean; closedOffsetMs: number | null };
    let deliver!: (snapshot: Snapshot) => void;
    const bridge = {
      startVisible: jest.fn(async (_id: string) => true),
      finishVisible: jest.fn(async (_id: string) => ({ shown: true, returned: true, portClosed: true, passed: true })),
      observeVisible: jest.fn((_id: string) => new Promise<Snapshot>(resolve => { deliver = resolve; })),
      cancelVisible: jest.fn(async (_id: string) => {}),
    };
    mockBrowserQaBridge = bridge;
    const screen = render(<DiagnosticsSettingsGroup screenFocused />);
    fireEvent.press(screen.getByText("Expand"));
    expect(screen.queryByTestId("dualmind-browser-qa-observe")).toBeNull();
    await act(async () => { fireEvent.press(screen.getByTestId("dualmind-browser-qa-open")); });
    expect(bridge.startVisible).toHaveBeenCalledTimes(1);
    const id = bridge.startVisible.mock.calls[0][0];
    fireEvent.press(screen.getByTestId("dualmind-browser-qa-observe"));
    expect(bridge.observeVisible).toHaveBeenCalledTimes(1);
    expect(bridge.observeVisible).toHaveBeenCalledWith(id);
    if (mode !== "focused") screen.rerender(<DiagnosticsSettingsGroup screenFocused={false} />);
    if (mode === "blur-refocus") screen.rerender(<DiagnosticsSettingsGroup screenFocused />);
    await act(async () => { deliver({ available: true, portClosed: false, closedOffsetMs: null }); });
    expect(bridge.finishVisible).not.toHaveBeenCalled();
    expect(bridge.cancelVisible).not.toHaveBeenCalled();
    if (mode !== "focused") {
      expect(alert).not.toHaveBeenCalled();
      if (mode === "blur") screen.rerender(<DiagnosticsSettingsGroup screenFocused />);
    } else {
      expect(alert).toHaveBeenCalledTimes(1);
      expect(alert).toHaveBeenCalledWith("QA port status", "Port closure has not been recorded yet.");
    }
    if (mode === "blur-refocus") {
      const deliverStale = deliver;
      fireEvent.press(screen.getByTestId("dualmind-browser-qa-observe"));
      expect(bridge.observeVisible).toHaveBeenCalledTimes(2);
      expect(bridge.observeVisible).toHaveBeenNthCalledWith(2, id);
      expect(deliver).not.toBe(deliverStale);
      await act(async () => { deliver({ available: true, portClosed: true, closedOffsetMs: 1.25 }); });
      expect(alert).toHaveBeenCalledTimes(1);
      expect(alert).toHaveBeenCalledWith("QA port status", "Port closed. Time relative to deadline: 1.250 ms");
      expect(bridge.finishVisible).not.toHaveBeenCalled();
      expect(bridge.cancelVisible).not.toHaveBeenCalled();
    }
    await act(async () => { fireEvent.press(screen.getByTestId("dualmind-browser-qa-result")); });
    expect(bridge.finishVisible).toHaveBeenCalledTimes(1);
    expect(bridge.finishVisible).toHaveBeenCalledWith(id);
  } finally {
    mockBrowserQaBridge = null;
    if (currentState) Object.defineProperty(AppState, "currentState", currentState);
    else Reflect.deleteProperty(AppState, "currentState");
  }
});

describe.each(["normal", "blur-refocus", "background-active", "collapse-expand", "unmount"] as const)(
  "browser QA pending operation during %s",
  transition => {
    test.each(["start false", "start reject", "finish success", "finish reject", "start success"] as const)(
      "%s only presents in its original window",
      async outcome => {
        mockApplicationId = "com.danemadsen.maid.qa";
        jest.replaceProperty(Platform, "OS", "android");
        const original = Object.getOwnPropertyDescriptor(AppState, "currentState");
        let state: AppStateStatus = "active";
        Object.defineProperty(AppState, "currentState", { configurable: true, get: () => state });
        try {
          let notify!: (value: AppStateStatus) => void;
          jest.spyOn(AppState, "addEventListener").mockImplementation((_event, listener) => {
            notify = listener;
            return { remove: jest.fn() };
          });
          const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
          let settle!: () => void;
          const gate = new Promise<void>(resolve => { settle = resolve; });
          const finishing = outcome.startsWith("finish");
          const bridge = {
            startVisible: jest.fn(async (_id: string) => true),
            finishVisible: jest.fn(async (_id: string) =>
              ({ shown: true, returned: true, portClosed: true, passed: true })),
            cancelVisible: jest.fn(async (_id: string) => {}),
          };
          if (finishing) {
            bridge.finishVisible.mockImplementationOnce(async () => {
              await gate;
              if (outcome === "finish reject") throw new Error("finish unavailable");
              return { shown: true, returned: true, portClosed: true, passed: true };
            });
          } else {
            bridge.startVisible.mockImplementationOnce(async () => {
              await gate;
              if (outcome === "start reject") throw new Error("start unavailable");
              return outcome === "start success";
            });
          }
          mockBrowserQaBridge = bridge;
          const screen = render(<DiagnosticsSettingsGroup screenFocused />);
          const open = () => screen.getByTestId("dualmind-browser-qa-open");
          const finish = () => screen.getByTestId("dualmind-browser-qa-result");
          fireEvent.press(screen.getByText("Expand"));
          await act(async () => { fireEvent.press(open()); });
          expect(bridge.startVisible).toHaveBeenCalledTimes(1);
          const id = bridge.startVisible.mock.calls[0][0];
          if (finishing) {
            fireEvent.press(finish());
            expect(bridge.finishVisible).toHaveBeenCalledWith(id);
          }
          expect(finishing ? finish() : open()).toBeDisabled();
          if (transition === "blur-refocus") {
            screen.rerender(<DiagnosticsSettingsGroup screenFocused={false} />);
            screen.rerender(<DiagnosticsSettingsGroup screenFocused />);
          } else if (transition === "collapse-expand") {
            fireEvent.press(screen.getByText("Collapse"));
            fireEvent.press(screen.getByText("Expand"));
          } else if (transition === "background-active") {
            act(() => { state = "background"; notify(state); });
            act(() => { state = "active"; notify(state); });
          } else if (transition === "unmount") {
            screen.unmount();
          }
          await act(async () => { settle(); });
          if (transition === "normal" && outcome !== "start success") {
            const title = outcome === "start false" ? "Check unavailable"
              : outcome === "finish success" ? "Check passed" : "Error";
            expect(alert).toHaveBeenCalledTimes(1);
            expect(alert.mock.calls[0][0]).toBe(title);
          } else {
            expect(alert).not.toHaveBeenCalled();
          }
          if (transition === "unmount") return;
          if (outcome === "start success") {
            expect(finish()).toBeEnabled();
            await act(async () => { fireEvent.press(finish()); });
            expect(bridge.finishVisible).toHaveBeenCalledWith(id);
            expect(alert).toHaveBeenCalledWith("Check passed", expect.any(String));
          } else {
            expect(open()).toBeEnabled();
            await act(async () => { fireEvent.press(open()); });
            expect(bridge.startVisible).toHaveBeenCalledTimes(2);
            expect(bridge.startVisible.mock.calls[1][0]).not.toBe(id);
            expect(finish()).toBeEnabled();
          }
        } finally {
          mockBrowserQaBridge = null;
          if (original) Object.defineProperty(AppState, "currentState", original);
          else Reflect.deleteProperty(AppState, "currentState");
        }
      },
    );
  },
);
