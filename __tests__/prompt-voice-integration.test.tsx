import React, { useState } from "react";
import { Text } from "react-native";
import { act, fireEvent, render, waitFor } from "@testing-library/react-native";
import { ExpoSpeechRecognitionModule } from "expo-speech-recognition";
import PromptButton from "../components/buttons/prompt-button";

const mockPrompt = jest.fn();
const mockSetMappings = jest.fn();
const mockSetRoot = jest.fn();
let mockId = 0;
jest.mock("@/context", () => ({
  useChat: () => ({ mappings: {}, setMappings: mockSetMappings, root: undefined, setRoot: mockSetRoot }),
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

type Callback = (event?: { results: { transcript: string }[] }) => void;
const callbacks = new Map<string, Callback>();
const recognizer = ExpoSpeechRecognitionModule as unknown as {
  start: jest.Mock; stop: jest.Mock; abort: jest.Mock; addListener: jest.Mock;
};

beforeEach(() => {
  jest.clearAllMocks();
  callbacks.clear();
  recognizer.addListener.mockImplementation((event: string, callback: Callback) => {
    callbacks.set(event, callback);
    return { remove: jest.fn() };
  });
});

function Harness() {
  const [draft, setDraft] = useState("");
  return <>
    <Text testID="test-draft">{draft}</Text>
    <PromptButton promptText={draft} setPromptText={setDraft} images={[]} setImages={() => {}} />
  </>;
}

function emit(event: string, text?: string) {
  act(() => callbacks.get(event)?.(text === undefined ? undefined : { results: [{ transcript: text }] }));
}

test("Russian dictation updates the draft, and only a manual press sends it", async () => {
  const screen = render(<Harness />);
  fireEvent.press(screen.getByTestId("dictate-button"));
  await waitFor(() => expect(recognizer.start).toHaveBeenCalledWith(
    expect.objectContaining({ lang: "ru-RU", continuous: true })));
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
});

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
