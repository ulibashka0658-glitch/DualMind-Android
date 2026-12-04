import React, { useState } from "react";
import { Alert, Text } from "react-native";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { addNode, MessageNode } from "message-nodes";
import DrawerContent from "@/components/layout/drawer-content";

type Mappings = Record<string, MessageNode<string>>;
type ChatFixture = {
  root: string | undefined;
  mappings: Mappings;
  setRoot: React.Dispatch<React.SetStateAction<string | undefined>>;
  setMappings: React.Dispatch<React.SetStateAction<Mappings>>;
};
let mockChat: ChatFixture;
const mockStopForChat = jest.fn(async (_root: string) => {});
beforeEach(() => { mockStopForChat.mockClear(); });

jest.mock("@/context", () => ({
  useChat: () => mockChat,
  useLLM: () => ({ stopForChat: mockStopForChat }),
  useSystem: () => ({ colorScheme: {}, systemPrompt: "" }),
}));
jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock("@/components/buttons/icon-button", () => ({
  MaterialIconButton: ({ testID, onPress, disabled }: { testID: string; onPress: () => void; disabled?: boolean }) =>
    require("react").createElement(require("react-native").TouchableOpacity, { testID, onPress, disabled }),
}));

function Harness() {
  const [mappings, setMappings] = useState<Mappings>(() => {
    let data = addNode<string>({}, "a", "system", "", "a", undefined, undefined, { title: "Test alpha" });
    data = addNode<string>(data, "a1", "user", "Alpha payload", "a", "a");
    data = addNode<string>(data, "b", "system", "", "b", undefined, undefined, { title: "Test bravo" });
    return addNode<string>(data, "b1", "user", "Bravo payload", "b", "b");
  });
  const [root, setRoot] = useState<string | undefined>("a");
  mockChat = { root, setRoot, mappings, setMappings };
  return <>
    <Text testID="mapped-messages">{Object.keys(mappings).sort().join(",")}</Text>
    <Text testID="selected-root">{root ?? "none"}</Text>
    <DrawerContent />
  </>;
}

it("preserves archived messages when active chats are cleared and restores the original thread", () => {
  render(<Harness />);
  fireEvent(screen.getByText("Test alpha"), "longPress");
  fireEvent.press(screen.getByText("В архив"));
  expect(screen.getByTestId("selected-root")).toHaveTextContent("none");
  expect(screen.queryByText("Test alpha")).toBeNull();
  expect(mockStopForChat).not.toHaveBeenCalled();

  fireEvent.press(screen.getByTestId("clear-chats-button"));
  fireEvent.press(screen.getByTestId("clear-chats-confirm-button"));
  expect(screen.getByTestId("mapped-messages")).toHaveTextContent(/^a,a1$/);
  expect(mockStopForChat.mock.calls).toEqual([["b"]]);

  fireEvent.press(screen.getByText("Открыть архив"));
  fireEvent(screen.getByText("Test alpha"), "longPress");
  fireEvent.press(screen.getByText("Восстановить"));
  fireEvent.press(screen.getByText("Показать чаты"));
  fireEvent.press(screen.getByText("Test alpha"));
  expect(screen.getByTestId("selected-root")).toHaveTextContent(/^a$/);
  expect(mockChat.mappings.a1.content).toBe("Alpha payload");
});

it("deletes only the selected chat after an explicit confirmation", () => {
  const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
  try {
    render(<Harness />);
    fireEvent(screen.getByText("Test alpha"), "longPress");
    fireEvent.press(screen.getByText("Удалить чат"));
    expect(screen.getByTestId("mapped-messages")).toHaveTextContent(/^a,a1,b,b1$/);
    const buttons = alert.mock.calls[0]?.[2];
    expect(buttons?.some(button => button.style === "cancel")).toBe(true);
    const confirm = buttons?.find(button => button.style === "destructive")?.onPress;
    expect(confirm).toBeDefined();
    expect(mockStopForChat).not.toHaveBeenCalled();
    act(() => { confirm?.(); });
    expect(screen.getByTestId("mapped-messages")).toHaveTextContent(/^b,b1$/);
    expect(mockStopForChat.mock.calls).toEqual([["a"]]);
    expect(screen.getByText("Test bravo")).toBeTruthy();
    expect(mockChat.mappings.b1.content).toBe("Bravo payload");
  } finally {
    alert.mockRestore();
  }
});
