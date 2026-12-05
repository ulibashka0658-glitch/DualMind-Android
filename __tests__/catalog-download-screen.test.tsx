import React, { useState } from "react";
import { Alert } from "react-native";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import Download from "@/app/download";
import { catalogNativeKey } from "@/utilities/catalog-native-transfers";

const mockCancel = jest.fn<Promise<boolean>, [string]>();
const mockQuery = jest.fn<Promise<{ state: string; bytes: number; total: number } | null>, [string]>();
const mockEnqueue = jest.fn<Promise<string>, [string, string, string]>();
const mockImport = jest.fn<Promise<string>, [string]>();
const mockUnlink = jest.fn<Promise<void>, [string]>();
type ModelFiles = Record<string, string>;
let mockModels: { modelFiles: ModelFiles; setModelFiles: React.Dispatch<React.SetStateAction<ModelFiles>> };

jest.mock("@/context", () => ({
  useLLM: () => ({ ...mockModels, setModelKey: () => {} }),
  useSystem: () => ({ colorScheme: {} }),
}));
jest.mock("@/models.json", () => [{
  id: "fixture", name: "Synthetic model", repo: "example/model", branch: "main", tags: {Q4: "q.gguf"},
}]);
jest.mock("@/components/dropdowns/dropdown", () => ({ __esModule: true, default: () => null }));
jest.mock("@/components/buttons/icon-button", () => ({
  MaterialIconButton: ({ icon, onPress, disabled }: { icon: string; onPress: () => void; disabled?: boolean }) =>
    require("react").createElement(require("react-native").TouchableOpacity, { testID: icon, onPress, disabled }),
}));
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
jest.mock("@react-native-async-storage/async-storage", () => ({ getItem: async () => null }));
jest.mock("expo-file-system/legacy", () => ({
  documentDirectory: "file:///test/",
  deleteAsync: (uri: string) => mockUnlink(uri),
  getInfoAsync: async () => ({ exists: true, isDirectory: false, size: 12 }),
}));
jest.mock("@/utils/dualmind-native-download", () => ({
  nativeDownloaderAvailable: () => true,
  nativeDownloads: {
    cancel: (key: string) => mockCancel(key),
    query: (key: string) => mockQuery(key),
    enqueue: (key: string, url: string, file: string) => mockEnqueue(key, url, file),
    importCompleted: (key: string) => mockImport(key),
  },
}));

const catalogKey = "fixture:Q4";
const key = catalogNativeKey(catalogKey, "https://huggingface.co/example/model/resolve/main/q.gguf");
const path = "file:///test/native/42.gguf";
function Harness({ downloaded = false }: { downloaded?: boolean }) {
  const [modelFiles, setModelFiles] = useState<ModelFiles>(downloaded ? { [catalogKey]: path } : {});
  mockModels = { modelFiles, setModelFiles };
  return <Download />;
}

beforeEach(() => {
  jest.resetAllMocks();
  mockUnlink.mockResolvedValue(undefined);
  mockQuery.mockResolvedValue(null);
  mockEnqueue.mockResolvedValue("42");
  mockImport.mockResolvedValue(path);
});
afterEach(() => jest.restoreAllMocks());

it("forgets the exact completed job before deleting its file, and does not restore it after reopening", async () => {
  const completed = { state: "completed", bytes: 12, total: 12 };
  let savedJob: typeof completed | null = completed;
  mockQuery.mockImplementation(async () => savedJob);
  mockCancel.mockImplementation(async job => { expect(job).toBe(key); savedJob = null; return true; });
  const messages = jest.spyOn(Alert, "alert").mockImplementation(() => {});
  const app = render(<Harness downloaded />);
  fireEvent.press(screen.getByText("Скачать модели"));
  fireEvent.press(screen.getByTestId("delete"));
  expect(mockCancel).not.toHaveBeenCalled();
  await act(async () => { messages.mock.calls[0]?.[2]?.find(button => button.style === "destructive")?.onPress?.(); });
  expect(mockUnlink).toHaveBeenCalledWith(path);
  expect(mockCancel.mock.invocationCallOrder[0]).toBeLessThan(mockUnlink.mock.invocationCallOrder[0]);
  expect(mockModels.modelFiles).toEqual({});
  app.unmount();
  render(<Harness />);
  await waitFor(() => expect(mockQuery).toHaveBeenCalledWith(key));
  expect(mockEnqueue).not.toHaveBeenCalled();
  expect(mockImport).not.toHaveBeenCalled();
});

it("leaves the model file and mapping intact if Android refuses to forget the job", async () => {
  mockCancel.mockResolvedValue(false);
  jest.spyOn(console, "error").mockImplementation(() => {});
  const messages = jest.spyOn(Alert, "alert").mockImplementation(() => {});
  render(<Harness downloaded />);
  fireEvent.press(screen.getByText("Скачать модели"));
  fireEvent.press(screen.getByTestId("delete"));
  await act(async () => { messages.mock.calls[0]?.[2]?.find(button => button.style === "destructive")?.onPress?.(); });
  expect(mockCancel).toHaveBeenCalledWith(key);
  expect(mockUnlink).not.toHaveBeenCalled();
  expect(mockModels.modelFiles).toEqual({ [catalogKey]: path });
});

it("reuses a pending primary job without enqueuing a replacement", async () => {
  mockQuery.mockResolvedValueOnce({ state: "pending", bytes: 0, total: 12 })
    .mockResolvedValueOnce({ state: "completed", bytes: 12, total: 12 });
  jest.spyOn(Alert, "alert").mockImplementation(() => {});
  render(<Harness />);
  await waitFor(() => expect(mockImport).toHaveBeenCalledWith(key));
  expect(mockEnqueue).not.toHaveBeenCalled();
});

it("does not recreate a job that disappeared between checking and reattaching", async () => {
  mockQuery.mockResolvedValueOnce({ state: "completed", bytes: 12, total: 12 }).mockResolvedValueOnce(null);
  render(<Harness />);
  await waitFor(() => expect(mockQuery).toHaveBeenCalledTimes(2));
  expect(mockEnqueue).not.toHaveBeenCalled();
  expect(mockImport).not.toHaveBeenCalled();
});
