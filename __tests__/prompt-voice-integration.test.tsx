import React, { useReducer } from "react";
import { initialSpeechDraft, reduceSpeechDraft } from "../utilities/speech-draft";
import { AppState, Platform, Text, TextInput, type AppStateStatus } from "react-native";
import { act, fireEvent, render, waitFor } from "@testing-library/react-native";
import { ExpoSpeechRecognitionModule } from "expo-speech-recognition";
import PromptButton from "../components/buttons/prompt-button";

let mockApplicationId = "com.danemadsen.maid";
let mockRoot: string | undefined;
jest.mock("expo-application", () => ({ get applicationId() { return mockApplicationId; } }));
const mockPrompt = jest.fn();
const mockSetMappings = jest.fn();
const mockSetRoot = jest.fn();
let mockId = 0;
jest.mock("@/context", () => ({
  useChat: () => ({ mappings: {}, setMappings: mockSetMappings, root: mockRoot, setRoot: mockSetRoot }),
  useSystem: () => ({ systemPrompt: "", colorScheme: { primary: "#222" } }),
  useLLM: () => ({ ready: true, busy: false, prompt: mockPrompt, type: "Llama", parameters: {} }),
}));
jest.mock("@/components/buttons/icon-button", () => ({
  MaterialIconButton: ({ testID, onPress, disabled }: { testID: string; onPress: () => void; disabled?: boolean }) => {
    const { TouchableOpacity } = require("react-native");
    return require("react").createElement(TouchableOpacity, { testID, disabled, onPress });
  },
}));
jest.mock("expo-crypto", () => ({ randomUUID: () => "voice-test-" + ++mockId }));
jest.mock("@/utilities/metadata", () => ({ __esModule: true, default: () => ({}) }));

type Callback = (event?: { results: { transcript: string }[]; isFinal?: boolean }) => void;
const callbacks = new Map<string, Callback>();
const recognizer = ExpoSpeechRecognitionModule as unknown as {
  start: jest.Mock; stop: jest.Mock; abort: jest.Mock; addListener: jest.Mock;
};

beforeEach(() => {
  jest.clearAllMocks();
  mockRoot = undefined;
  jest.spyOn(AppState, "addEventListener").mockReturnValue({ remove: jest.fn() });
  callbacks.clear();
  recognizer.addListener.mockImplementation((event: string, callback: Callback) => {
    callbacks.set(event, callback);
    return { remove: jest.fn() };
  });
});

function Harness({ screenFocused = true }: { screenFocused?: boolean } = {}) {
  const [{ text: draft }, dispatchDraft] = useReducer(reduceSpeechDraft, initialSpeechDraft);
  return <>
    <Text testID="test-draft">{draft}</Text>
    <TextInput testID="test-manual" onChangeText={text => dispatchDraft({ type: "edit", text })} />
    <PromptButton promptText={draft} dispatchDraft={dispatchDraft} screenFocused={screenFocused} images={[]} setImages={() => {}} />
  </>;
}

function emit(event: string, text?: string, isFinal = false) {
  act(() => callbacks.get(event)?.(text === undefined ? undefined : { results: [{ transcript: text }], isFinal }));
}

test("Russian dictation updates the draft, and only a manual press sends it", async () => {
  const screen = render(<Harness />);
  await act(async () => { fireEvent.press(screen.getByTestId("dictate-button")); });
  expect(recognizer.start).toHaveBeenCalledWith(
    expect.objectContaining({ lang: "ru-RU", continuous: true }));
  emit("start");
  expect(screen.getByText("● Запись")).toBeTruthy();
  emit("result", "Добрый");
  emit("result", "Добрый вечер");
  expect(screen.getByTestId("test-draft")).toHaveTextContent("Добрый вечер");
  expect(mockPrompt).not.toHaveBeenCalled();
  fireEvent.press(screen.getByTestId("send-dictated-button"));
  expect(mockPrompt).toHaveBeenCalledTimes(1);
  expect(mockPrompt.mock.calls[0][0]).toEqual(expect.arrayContaining([
    expect.objectContaining({ role: "user", content: "Добрый вечер" }),
  ]));
  emit("result", "Запоздалый результат");
  emit("end");
  expect(screen.queryByText("● Запись")).toBeNull();
  expect(screen.queryByText("Запоздалый результат")).toBeNull();
  expect(mockPrompt).toHaveBeenCalledTimes(1);
}, 15000);

test("stopping dictation preserves the draft without submitting", async () => {
  const screen = render(<Harness />);
  fireEvent.press(screen.getByTestId("dictate-button"));
  await waitFor(() => expect(recognizer.start).toHaveBeenCalledTimes(1));
  emit("start");
  emit("result", "Проверка");
  fireEvent.press(screen.getByTestId("stop-dictate-button"));
  emit("end");
  expect(recognizer.stop).toHaveBeenCalledTimes(1);
  expect(screen.getByTestId("test-draft")).toHaveTextContent("Проверка");
  expect(screen.getByTestId("send-button")).toBeTruthy();
  expect(mockPrompt).not.toHaveBeenCalled();
});

test("restarting ignores old results while the next recognizer is still starting", async () => {
  const screen = render(<Harness />);
  fireEvent.press(screen.getByTestId("dictate-button"));
  await waitFor(() => expect(recognizer.start).toHaveBeenCalledTimes(1));
  emit("start");
  emit("result", "Первый ответ");
  const button = screen.getByTestId("send-dictated-button");
  act(() => {
    fireEvent.press(button);
    fireEvent.press(button);
  });
  expect(mockPrompt).toHaveBeenCalledTimes(1);
  emit("end");
  fireEvent.press(screen.getByTestId("dictate-button"));
  await waitFor(() => expect(recognizer.start).toHaveBeenCalledTimes(2));
  emit("result", "Старая запись");
  expect(screen.queryByText("Старая запись")).toBeNull();
  emit("start");
  emit("result", "Новая запись");
  expect(screen.getByTestId("test-draft")).toHaveTextContent("Новая запись");
  expect(mockPrompt).toHaveBeenCalledTimes(1);
});

test("a synchronous stop failure does not consume a manual send", async () => {
  const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
  try {
    recognizer.stop.mockImplementationOnce(() => { throw new Error("Bridge failed"); });
    const screen = render(<Harness />);
    fireEvent.press(screen.getByTestId("dictate-button"));
    await waitFor(() => expect(recognizer.start).toHaveBeenCalledTimes(1));
    emit("start");
    emit("result", "Отправить один раз");
    fireEvent.press(screen.getByTestId("send-dictated-button"));
    expect(recognizer.abort).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("● Запись")).toBeNull();
    expect(mockPrompt).toHaveBeenCalledTimes(1);
  } finally {
    warn.mockRestore();
  }
});

test("final segments accumulate, repeated words survive, and Send stays manual", async () => {
  const screen = render(<Harness />);
  fireEvent.press(screen.getByTestId("dictate-button"));
  await waitFor(() => expect(recognizer.start).toHaveBeenCalledTimes(1));
  emit("start");
  emit("result", "Пр");
  emit("result", "Привет", true);
  emit("result", "Привет", true);
  expect(screen.getByTestId("test-draft")).toHaveTextContent("Привет Привет");
  expect(mockPrompt).not.toHaveBeenCalled();
  fireEvent.press(screen.getByTestId("send-dictated-button"));
  expect(mockPrompt).toHaveBeenCalledTimes(1);
});

test("manual edits freeze the old hypothesis and stop ignores a late segment", async () => {
  const screen = render(<Harness />);
  fireEvent.press(screen.getByTestId("dictate-button"));
  await waitFor(() => expect(recognizer.start).toHaveBeenCalledTimes(1));
  emit("start");
  emit("result", "Старая");
  fireEvent.changeText(screen.getByTestId("test-manual"), "Моя фраза");
  emit("result", "Дальше");
  fireEvent.press(screen.getByTestId("stop-dictate-button"));
  emit("result", "Слишком поздно", true);
  emit("end");
  expect(screen.getByTestId("test-draft")).toHaveTextContent("Моя фраза Дальше");
  expect(mockPrompt).not.toHaveBeenCalled();
});

test("replaying a final update on the same input is pure", () => {
  const input = { text: "Привет как", hypothesis: "как", phase: "recording" } as const;
  const action = { type: "segment", transcript: "как дела", isFinal: true } as const;
  expect(reduceSpeechDraft(input, action)).toEqual(reduceSpeechDraft(input, action));
  expect(reduceSpeechDraft(input, action).text).toBe("Привет как дела");
  expect(input.hypothesis).toBe("как");
});

test("standard dictation cannot start after its permission result outlives the screen", async () => {
  const permission = jest.mocked(ExpoSpeechRecognitionModule.getPermissionsAsync);
  let deliver!: (value: Awaited<ReturnType<typeof permission>>) => void;
  permission.mockImplementationOnce(() => new Promise(resolve => { deliver = resolve; }));
  const screen = render(<Harness />);
  fireEvent.press(screen.getByTestId("dictate-button"));
  expect(deliver).toBeDefined();
  screen.unmount();
  await act(async () => { deliver({ granted: true } as Awaited<ReturnType<typeof permission>>); });
  expect(recognizer.start).not.toHaveBeenCalled();
  expect(recognizer.abort).not.toHaveBeenCalled(); // no recording was started
  expect(mockPrompt).not.toHaveBeenCalled();
});

test("standard dictation stops on background and keeps the unsent draft", async () => {
  let stateChange: ((state: AppStateStatus) => void) | undefined;
  jest.mocked(AppState.addEventListener).mockImplementation((_event, listener) => {
    stateChange = listener;
    return { remove: jest.fn() };
  });
  const screen = render(<Harness />);
  try {
    await act(async () => { fireEvent.press(screen.getByTestId("dictate-button")); });
    emit("start");
    emit("result", "Оставить черновик");
    act(() => stateChange?.("inactive"));
    expect(recognizer.abort).not.toHaveBeenCalled(); // permission sheets can briefly take focus
    act(() => stateChange?.("background"));
    expect(recognizer.abort).toHaveBeenCalledTimes(1);
    emit("result", "Запоздалый результат");
    emit("end");
    expect(screen.queryByText("● Запись")).toBeNull();
    expect(screen.getByTestId("test-draft")).toHaveTextContent("Оставить черновик");
    expect(mockPrompt).not.toHaveBeenCalled();
  } finally {
    screen.unmount();
  }
});

test("leaving the chat invalidates a delayed microphone permission without unmounting", async () => {
  const permission = jest.mocked(ExpoSpeechRecognitionModule.getPermissionsAsync);
  let deliver!: (value: Awaited<ReturnType<typeof permission>>) => void;
  permission.mockImplementationOnce(() => new Promise(resolve => { deliver = resolve; }));
  const screen = render(<Harness screenFocused />);
  fireEvent.press(screen.getByTestId("dictate-button"));
  expect(deliver).toBeDefined();
  screen.rerender(<Harness screenFocused={false} />);
  fireEvent.press(screen.getByTestId("dictate-button"));
  expect(permission).toHaveBeenCalledTimes(1);
  screen.rerender(<Harness screenFocused />);
  await act(async () => { deliver({ granted: true } as Awaited<ReturnType<typeof permission>>); });
  expect(recognizer.start).not.toHaveBeenCalled();

  await act(async () => { fireEvent.press(screen.getByTestId("dictate-button")); });
  expect(recognizer.start).toHaveBeenCalledTimes(1);
  expect(mockPrompt).not.toHaveBeenCalled();
});

test("selecting a different chat stops the old dictation on the same screen", async () => {
  mockRoot = "first-test-chat";
  const screen = render(<Harness screenFocused />);
  await act(async () => { fireEvent.press(screen.getByTestId("dictate-button")); });
  emit("start");
  emit("result", "Черновик");
  mockRoot = "second-test-chat";
  screen.rerender(<Harness screenFocused />);
  expect(recognizer.abort).toHaveBeenCalledTimes(1);
  emit("result", "Поздняя фраза");
  emit("end");
  expect(screen.queryByText("● Запись")).toBeNull();
  expect(screen.getByTestId("test-draft")).toHaveTextContent("Черновик");
  expect(mockPrompt).not.toHaveBeenCalled();
});

describe("scoped Android QA dictation", () => {
  const qa = Object.assign(recognizer, {
    dualmindSpeechVersion: jest.fn().mockReturnValue(1),
    dualmindSpeechStart: jest.fn(),
    dualmindSpeechStop: jest.fn(),
    dualmindSpeechCancel: jest.fn(),
  });
  const permission = ExpoSpeechRecognitionModule.getPermissionsAsync as jest.Mock;
  let previousOS: typeof Platform.OS;
  beforeEach(() => {
    previousOS = Platform.OS;
    Object.assign(Platform, { OS: "android" });
    mockApplicationId = "com.danemadsen.maid.qa";
  });
  afterEach(() => {
    Object.assign(Platform, { OS: previousOS });
    mockApplicationId = "com.danemadsen.maid";
  });

  function packet(id: string, kind: string, detail?: unknown) {
    act(() => (callbacks.get("dualmindSpeechV1") as unknown as ((p: unknown) => void) | undefined)
      ?.({ version: 1, id, kind, detail }));
  }
  async function begin(screen: ReturnType<typeof render>, n = 1): Promise<string> {
    fireEvent.press(screen.getByTestId("dictate-button"));
    await waitFor(() => expect(qa.dualmindSpeechStart).toHaveBeenCalledTimes(n));
    const id = qa.dualmindSpeechStart.mock.calls[n - 1][0] as string;
    packet(id, "accepted");
    packet(id, "started");
    return id;
  }
  const result = (id: string, transcript: string, isFinal = true) =>
    packet(id, "result", { isFinal, results: [{ transcript }] });

  test("two taps during permission check open only one attempt and cancellation prevents native start", async () => {
    let grant!: (v: { granted: boolean; canAskAgain: boolean }) => void;
    permission.mockImplementationOnce(() => new Promise(resolve => { grant = resolve; }));
    const screen = render(<Harness />);
    expect([...callbacks.keys()]).toEqual(["dualmindSpeechV1"]);
    const mic = screen.getByTestId("dictate-button");
    act(() => {
      fireEvent.press(mic);
      fireEvent.press(mic);
    });
    expect(permission).toHaveBeenCalledTimes(1);
    fireEvent.press(screen.getByTestId("cancel-dictation-button"));
    await act(async () => { grant({ granted: true, canAskAgain: false }); });
    expect(qa.dualmindSpeechStart).not.toHaveBeenCalled();
    expect(recognizer.start).not.toHaveBeenCalled();
  });

  test("Stop accepts one final and keeps waiting for owned close", async () => {
    const screen = render(<Harness />);
    const id = await begin(screen);
    result(id, "Старый", false);
    fireEvent.press(screen.getByTestId("stop-dictate-button"));
    expect(qa.dualmindSpeechStop).toHaveBeenCalledWith(id);
    result(id, "Не финал", false);
    result(id, "Один финал");
    result(id, "Лишний текст");
    expect(screen.getByTestId("test-draft")).toHaveTextContent("Один финал");
    expect(screen.queryByTestId("dictate-button")).toBeNull();
    packet(id, "closed");
    expect(mockPrompt).not.toHaveBeenCalled();
  });

  test("moving to another route cancels the scoped recording without sending the draft", async () => {
    const screen = render(<Harness screenFocused />);
    const id = await begin(screen);
    result(id, "Черновик", false);
    screen.rerender(<Harness screenFocused={false} />);
    expect(qa.dualmindSpeechCancel).toHaveBeenCalledTimes(1);
    expect(qa.dualmindSpeechCancel).toHaveBeenCalledWith(id);
    result(id, "Поздний текст");
    packet(id, "closed");
    expect(screen.queryByText("● Запись")).toBeNull();
    expect(screen.getByTestId("test-draft")).toHaveTextContent("Черновик");
    expect(mockPrompt).not.toHaveBeenCalled();
  });

  test("old close cannot end a newer attempt and QA manual Send submits once", async () => {
    const screen = render(<Harness />);
    const old = await begin(screen);
    packet(old, "closed");
    const id = await begin(screen, 2);
    packet(old, "closed");
    expect(screen.getByText("● Запись")).toBeTruthy();
    result(id, "Сказать один раз", false);
    const send = screen.getByTestId("send-dictated-button");
    act(() => {
      fireEvent.press(send);
      fireEvent.press(send);
    });
    result(id, "Слишком поздно");
    expect(qa.dualmindSpeechCancel).toHaveBeenCalledTimes(1);
    expect(qa.dualmindSpeechCancel).toHaveBeenCalledWith(id);
    expect(mockPrompt).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("Слишком поздно")).toBeNull();
  });
});
