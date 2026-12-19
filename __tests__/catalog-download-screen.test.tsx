import React, { useState } from "react";
import { Alert, Platform } from "react-native";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import Download from "@/app/download";
import { catalogNativeKey } from "@/utilities/catalog-native-transfers";

const mockCancel = jest.fn<Promise<boolean>, [string]>();
const mockQuery = jest.fn<Promise<{ state: string; bytes: number; total: number } | null>, [string]>();
const mockEnqueue = jest.fn<Promise<string>, [string, string, string]>();
const mockImport = jest.fn<Promise<string>, [string]>();
const mockUnlink = jest.fn<Promise<void>, [string]>();
const mockSelectModel = jest.fn();
const mockSelectProjector = jest.fn();
const mockRememberProjector = jest.fn();
const mockResume = jest.fn<Promise<{ status: number; uri: string; headers?: Record<string, string> } | undefined>, [string]>();
const mockDownload = jest.fn<Promise<{ status: number; uri: string } | undefined>, [string]>();
let mockSavedData = "saved";
let mockInitialSize: number | undefined;
const mockSetItem = jest.fn();
const mockStart = jest.fn();
const mockPause = jest.fn();
const mockRemoveItem = jest.fn();
let mockResumeKey: string | undefined;
let mockProjector = false;
let mockSkipProjectorProgress = false;
let mockNativeAvailable = true;
let mockFileSize = 12;
let mockVersion = 3;
let mockActiveModel = "active:Q8";
type ModelFiles = Record<string, string>;
let mockModels: { modelFiles: ModelFiles; setModelFiles: React.Dispatch<React.SetStateAction<ModelFiles>> };

jest.mock("@/context", () => ({
  useLLM: () => ({
    ...mockModels, modelKey: mockActiveModel, projectorKey: "active:Q8",
    setModelKey: mockSelectModel, setProjectorKey: mockSelectProjector, setProjectorFiles: mockRememberProjector,
  }),
  useSystem: () => ({ colorScheme: {} }),
}));
jest.mock("@/models.json", () => [{
  id: "fixture", name: "Synthetic model", repo: "example/model", branch: "main", tags: {
    get Q4() { return mockProjector ? ["q.gguf", "projector.gguf"] : "q.gguf"; },
  },
}]);
jest.mock("@/components/dropdowns/dropdown", () => ({ __esModule: true, default: () => null }));
jest.mock("@/components/buttons/icon-button", () => ({
  MaterialIconButton: ({ icon, onPress, disabled }: { icon: string; onPress: () => void; disabled?: boolean }) =>
    require("react").createElement(require("react-native").TouchableOpacity, { testID: icon, onPress, disabled }),
}));
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
jest.mock("@react-native-async-storage/async-storage", () => ({
  getItem: async (key: string) => key === mockResumeKey ? mockSavedData : null,
  setItem: (key: string, value: string) => mockSetItem(key, value),
  removeItem: (key: string) => mockRemoveItem(key),
}));
jest.mock("expo-file-system/legacy", () => ({
  documentDirectory: "file:///test/",
  deleteAsync: (uri: string) => mockUnlink(uri),
  getInfoAsync: async (uri: string) => ({
    exists: true, isDirectory: false, size: mockInitialSize !== undefined && !mockResume.mock.calls.length && !mockDownload.mock.calls.length
      ? mockInitialSize
      : mockProjector && uri.endsWith("/q.gguf") ? 24 : mockFileSize,
  }),
  createDownloadResumable: (url: string, uri: string, _: unknown, progress: (value: { totalBytesWritten: number; totalBytesExpectedToWrite: number }) => void, data?: string) => {
    mockStart(url, data);
    const report = () => progress({ totalBytesWritten: 10, totalBytesExpectedToWrite: 24 });
    return {
      pauseAsync: mockPause,
      downloadAsync: () => {
        if (!mockSkipProjectorProgress || uri.endsWith("/q.gguf")) report();
        return mockDownload(uri);
      },
      resumeAsync: () => { report(); return mockResume(uri); },
    };
  },
  EncodingType: { Base64: "base64" },
  readAsStringAsync: async (uri: string, opts: { position: number; length: number }) => {
    const bytes = Buffer.alloc(mockProjector && uri.endsWith("/q.gguf") ? 24 : mockFileSize);
    bytes.write("GGUF");
    if (bytes.length >= 8) bytes.writeUInt32LE(mockVersion, 4);
    return bytes.subarray(opts.position, opts.position + opts.length).toString("base64");
  },
}));
jest.mock("@/utils/dualmind-native-download", () => ({
  nativeDownloaderAvailable: () => mockNativeAvailable,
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
  mockResumeKey = undefined;
  mockSavedData = "saved";
  mockInitialSize = undefined;
  mockDownload.mockImplementation(async uri => ({ status: 200, uri }));
  mockProjector = false;
  mockSkipProjectorProgress = false;
  mockNativeAvailable = true;
  mockFileSize = 12;
  mockVersion = 3;
  mockActiveModel = "active:Q8";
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
  mockQuery.mockClear();
  render(<Harness />);

  // The new mount must make its own lookup; await that native reply directly
  // instead of polling a spy that might already have been called on deletion.
  expect(mockQuery).toHaveBeenCalledTimes(1);
  expect(mockQuery).toHaveBeenCalledWith(key);
  await act(async () => { expect(await mockQuery.mock.results[0].value).toBeNull(); });
  expect(mockEnqueue).not.toHaveBeenCalled();
  expect(mockImport).not.toHaveBeenCalled();
}, 15_000); // Includes the suite's cold React Native render and a remount.

it.each(["false", "rejection"] as const)("leaves the file and mapping intact if native removal returns %s", async outcome => {
  if (outcome === "false") mockCancel.mockResolvedValue(false);
  else mockCancel.mockRejectedValue(new Error("Android download still present"));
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
  expect(mockSelectModel).not.toHaveBeenCalled();
  expect(mockSelectProjector).not.toHaveBeenCalled();
});

it("does not recreate a job that disappeared between checking and reattaching", async () => {
  mockQuery.mockResolvedValueOnce({ state: "completed", bytes: 12, total: 12 }).mockResolvedValueOnce(null);
  render(<Harness />);
  await waitFor(() => expect(mockQuery).toHaveBeenCalledTimes(2));
  expect(mockEnqueue).not.toHaveBeenCalled();
  expect(mockImport).not.toHaveBeenCalled();
});

it("still selects a model after a manual download", async () => {
  mockQuery.mockResolvedValueOnce(null).mockResolvedValueOnce({ state: "completed", bytes: 12, total: 12 });
  jest.spyOn(Alert, "alert").mockImplementation(() => {});
  render(<Harness />);
  fireEvent.press(screen.getByText("Скачать модели"));
  fireEvent.press(screen.getByTestId("download"));

  await waitFor(() => expect(mockSelectModel).toHaveBeenCalledWith(catalogKey));
  expect(mockEnqueue).toHaveBeenCalledWith(key, "https://huggingface.co/example/model/resolve/main/q.gguf", "q.gguf");
  expect(mockSelectProjector).toHaveBeenCalledWith(undefined);
});

it("registers the downloaded file without overwriting a selection made during the transfer", async () => {
  mockQuery.mockResolvedValueOnce(null).mockResolvedValueOnce({ state: "completed", bytes: 12, total: 12 });
  let finish!: (value: string) => void;
  mockImport.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  jest.spyOn(Alert, "alert").mockImplementation(() => {});
  const app = render(<Harness />);
  fireEvent.press(screen.getByText("Скачать модели"));
  fireEvent.press(screen.getByTestId("download"));
  await waitFor(() => expect(mockImport).toHaveBeenCalledWith(key));

  mockActiveModel = "new:Q5";
  app.rerender(<Harness />);
  await act(async () => finish(path));

  expect(mockModels.modelFiles).toEqual({ [catalogKey]: path });
  expect(mockSelectModel).not.toHaveBeenCalled();
  expect(mockSelectProjector).not.toHaveBeenCalled();
});

it("does not enqueue or import a replacement if the saved download status cannot be read", async () => {
  const error = new Error("Android download status unavailable");
  mockQuery.mockRejectedValueOnce(error);
  const log = jest.spyOn(console, "error").mockImplementation(() => {});
  render(<Harness />);
  await waitFor(() => expect(log).toHaveBeenCalledWith("Download restoration failed:", error));
  expect(mockQuery).toHaveBeenCalledTimes(1);
  expect(mockQuery).toHaveBeenCalledWith(key);
  expect(mockEnqueue).not.toHaveBeenCalled();
  expect(mockImport).not.toHaveBeenCalled();
  expect(mockSelectModel).not.toHaveBeenCalled();
});

it("does not register or select a restored model if the cached file is invalid", async () => {
  const completed = { state: "completed", bytes: 12, total: 12 };
  mockQuery.mockResolvedValueOnce(completed).mockResolvedValueOnce(completed);
  mockImport.mockRejectedValueOnce(new Error("Invalid GGUF header"));
  jest.spyOn(console, "error").mockImplementation(() => {});
  const messages = jest.spyOn(Alert, "alert").mockImplementation(() => {});
  render(<Harness />);
  await waitFor(() => expect(messages).toHaveBeenCalledWith(
    "Ошибка загрузки / Download error", "Invalid GGUF header",
  ));
  expect(mockImport).toHaveBeenCalledWith(key);
  expect(mockModels.modelFiles).toEqual({});
  expect(mockSelectModel).not.toHaveBeenCalled();
  expect(mockEnqueue).not.toHaveBeenCalled();
  expect(mockCancel).not.toHaveBeenCalled();
  expect(mockUnlink).not.toHaveBeenCalled();
});

it.each([4, 23])("rejects a truncated %i-byte GGUF in the Expo fallback", async size => {
  mockNativeAvailable = false;
  mockFileSize = size;
  jest.spyOn(console, "error").mockImplementation(() => {});
  const messages = jest.spyOn(Alert, "alert").mockImplementation(() => {});
  render(<Harness />);
  fireEvent.press(screen.getByText("Скачать модели"));
  fireEvent.press(screen.getByTestId("download"));
  await waitFor(() => expect(messages).toHaveBeenCalledWith(
    "Ошибка загрузки / Download error", "Incomplete GGUF header",
  ));
  expect(mockModels.modelFiles).toEqual({});
  expect(mockSelectModel).not.toHaveBeenCalled();
  expect(mockImport).not.toHaveBeenCalled();
  expect(mockUnlink).not.toHaveBeenCalled();
});

it.each([0, 1, 4, 0x03000000])("rejects unsupported version %i before registering a download", async version => {
  mockNativeAvailable = false;
  mockFileSize = 24;
  mockVersion = version;
  jest.spyOn(console, "error").mockImplementation(() => {});
  const messages = jest.spyOn(Alert, "alert").mockImplementation(() => {});
  render(<Harness />);
  fireEvent.press(screen.getByText("Скачать модели"));
  fireEvent.press(screen.getByTestId("download"));
  await waitFor(() => expect(messages).toHaveBeenCalledWith(
    "Ошибка загрузки / Download error", "Unsupported GGUF version",
  ));
  expect(mockRemoveItem).not.toHaveBeenCalled();
  expect(mockModels.modelFiles).toEqual({});
  expect(mockSelectModel).not.toHaveBeenCalled();
});

it.each([2, 3])("accepts a 24-byte GGUF v%i prefix in the Expo fallback", async version => {
  mockVersion = version;
  mockNativeAvailable = false;
  mockFileSize = 24;
  jest.spyOn(Alert, "alert").mockImplementation(() => {});
  render(<Harness />);
  fireEvent.press(screen.getByText("Скачать модели"));
  fireEvent.press(screen.getByTestId("download"));
  await waitFor(() => expect(mockSelectModel).toHaveBeenCalledWith(catalogKey));
  expect(mockModels.modelFiles).toEqual({ [catalogKey]: "file:///test/q.gguf" });
});

it.each(["q.gguf", "projector.gguf"])("keeps opaque iOS resume data when HTTP 206 leaves a truncated %s", async file => {
  jest.replaceProperty(Platform, "OS", "ios");
  mockNativeAvailable = false;
  mockProjector = file === "projector.gguf";
  mockFileSize = 23;
  const uri = `file:///test/${file}`;
  mockResumeKey = `dualmind-resume:https://huggingface.co/example/model/resolve/main/${file}:${uri}`;
  mockResume.mockResolvedValue({ status: 206, uri });
  jest.spyOn(console, "error").mockImplementation(() => {});
  const messages = jest.spyOn(Alert, "alert").mockImplementation(() => {});
  render(<Harness />);
  fireEvent.press(screen.getByText("Скачать модели"));
  fireEvent.press(screen.getByTestId("download"));
  await waitFor(() => expect(messages).toHaveBeenCalledWith(
    "Ошибка загрузки / Download error", "Incomplete GGUF header",
  ));
  expect(mockResume).toHaveBeenCalledWith(uri);
  expect(mockRemoveItem).not.toHaveBeenCalledWith(mockResumeKey);
  expect(mockModels.modelFiles).toEqual({});
  expect(mockRememberProjector).not.toHaveBeenCalled();
  expect(mockSelectModel).not.toHaveBeenCalled();
  expect(mockSelectProjector).not.toHaveBeenCalled();
  expect(mockUnlink).not.toHaveBeenCalled();
});

describe("Android Expo fallback with a saved byte offset", () => {
  const uri = "file:///test/q.gguf";
  const sha = "a".repeat(40);
  const pinned = `https://huggingface.co/example/model/resolve/${sha}/`;
  const token = (offset: string, revision = sha) => JSON.stringify({ offset, revision });
  const storageKey = `dualmind-resume:https://huggingface.co/example/model/resolve/main/q.gguf:${uri}`;

  beforeEach(() => {
    jest.replaceProperty(Platform, "OS", "android");
    mockNativeAvailable = false;
    mockInitialSize = 10;
    mockSavedData = token("10");
    jest.spyOn(global, "fetch").mockResolvedValue({ ok: true, json: async () => ({ sha }) } as Response);
    mockResumeKey = storageKey;
    mockFileSize = 24;
  });

  it.each(["10", "bogus", token("9"), token("10.0"), token("9007199254740992"), token("10", "../main")])(
    "stops before a request on invalid saved offset %s and permits an explicit clean retry",
    async saved => {
      mockSavedData = saved;
      mockRemoveItem.mockImplementation(() => { mockResumeKey = undefined; });
      jest.spyOn(console, "error").mockImplementation(() => {});
      const messages = jest.spyOn(Alert, "alert").mockImplementation(() => {});
      render(<Harness />);
      fireEvent.press(screen.getByText("Скачать модели"));
      fireEvent.press(screen.getByTestId("download"));
      await waitFor(() => expect(messages).toHaveBeenCalledWith(
        "Ошибка загрузки / Download error", expect.any(String),
      ));
      expect(mockRemoveItem).toHaveBeenCalledWith(storageKey);
      expect(mockDownload).not.toHaveBeenCalled();
      expect(mockResume).not.toHaveBeenCalled();
      expect(mockUnlink).not.toHaveBeenCalled();
      fireEvent.press(screen.getByTestId("download"));
      await waitFor(() => expect(mockSelectModel).toHaveBeenCalledWith(catalogKey));
      expect(mockDownload).toHaveBeenCalledTimes(1);
      expect(mockResume).not.toHaveBeenCalled();
    },
  );

  it("uses the paused projector revision for both files even if main moved", async () => {
    mockProjector = true;
    mockResumeKey = storageKey.replace("q.gguf", "projector.gguf")
      .replace("/test/q.gguf", "/test/fixture-Q4-projector.gguf");
    mockFileSize = 10;
    mockResume.mockImplementation(async uri => {
      mockFileSize = 24;
      return { status: 206, uri, headers: { "content-range": "bytes 10-23/24" } };
    });
    jest.spyOn(Alert, "alert").mockImplementation(() => {});
    render(<Harness />);
    fireEvent.press(screen.getByText("Скачать модели"));
    fireEvent.press(screen.getByTestId("download"));
    await waitFor(() => expect(mockSelectModel).toHaveBeenCalledWith(catalogKey));
    expect(fetch).not.toHaveBeenCalled();
    expect(mockStart.mock.calls).toEqual([[pinned + "q.gguf", undefined], [pinned + "projector.gguf", "10"]]);
  });

  it("does not save a stale projector length before the first projector bytes", async () => {
    mockProjector = true;
    mockSkipProjectorProgress = true;
    mockResumeKey = undefined;
    let stop!: () => void;
    const pending = new Promise<undefined>(resolve => { stop = () => resolve(undefined); });
    mockDownload.mockImplementation(async uri => uri.endsWith("/q.gguf") ? { status: 200, uri } : pending);
    mockPause.mockImplementation(async () => { stop(); return { resumeData: "10" }; });
    const alerts = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    render(<Harness />);
    fireEvent.press(screen.getByText("Скачать модели"));
    fireEvent.press(screen.getByTestId("download"));
    await waitFor(() => expect(mockDownload).toHaveBeenCalledWith("file:///test/fixture-Q4-projector.gguf"));
    fireEvent.press(screen.getByText("Остановить без сохранения"));
    await waitFor(() => expect(alerts).toHaveBeenCalled());
    expect(mockSetItem).not.toHaveBeenCalled();
    expect(mockSelectModel).not.toHaveBeenCalled();
  });

  it.each(["pinned", "offline", "resuming", "invalid"])("saves only safe pause data for %s", async mode => {
    const available = mode === "pinned";
    const resuming = mode === "resuming";
    if (!resuming) mockResumeKey = undefined;
    if (mode === "invalid") jest.mocked(fetch).mockResolvedValueOnce({
      ok: true, json: async () => ({ sha: "../main" }),
    } as Response);
    if (mode === "offline") jest.mocked(fetch).mockRejectedValueOnce(new Error("offline"));
    let stop!: () => void;
    const pending = new Promise<undefined>(resolve => { stop = () => resolve(undefined); });
    if (resuming) mockResume.mockReturnValue(pending);
    else mockDownload.mockReturnValue(pending);
    mockPause.mockImplementation(async () => { stop(); return { resumeData: "10" }; });
    const alerts = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    render(<Harness />);
    fireEvent.press(screen.getByText("Скачать модели"));
    fireEvent.press(screen.getByTestId("download"));
    fireEvent.press(await screen.findByText(available ? "Пауза" : "Остановить без сохранения"));
    await waitFor(() => expect(alerts).toHaveBeenCalled());
    expect(fetch).toHaveBeenCalledTimes(resuming ? 0 : 1);
    expect(mockStart).toHaveBeenCalledWith(available || resuming ? pinned + "q.gguf" :
      "https://huggingface.co/example/model/resolve/main/q.gguf", resuming ? "10" : undefined);
    if (available) expect(mockSetItem).toHaveBeenCalledWith(storageKey, token("10"));
    else {
      expect(mockSetItem).not.toHaveBeenCalled();
      expect(mockRemoveItem).toHaveBeenCalledWith(storageKey);
    }
    expect(mockSelectModel).not.toHaveBeenCalled();
  });

  async function attempt(status: number, range?: string) {
    mockResume.mockResolvedValue({ uri, status, headers: range ? { "cOnTeNt-RaNgE": range } : {} });
    jest.spyOn(console, "error").mockImplementation(() => {});
    const messages = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    render(<Harness />);
    fireEvent.press(screen.getByText("Скачать модели"));
    fireEvent.press(screen.getByTestId("download"));
    await waitFor(() => expect(messages).toHaveBeenCalledTimes(1));
    expect(mockResume).toHaveBeenCalledTimes(1);
    expect(mockResume).toHaveBeenCalledWith(uri);
    expect(mockDownload).not.toHaveBeenCalled();
    expect(mockEnqueue).not.toHaveBeenCalled();
    expect(mockRemoveItem).toHaveBeenCalledWith(storageKey);
    return messages;
  }

  it("clears the consumed Android offset even if the resumed GGUF is invalid", async () => {
    mockVersion = 0;
    const messages = await attempt(206, "bytes 10-23/24");
    expect(messages).toHaveBeenCalledWith("Ошибка загрузки / Download error", "Unsupported GGUF version");
    expect(mockModels.modelFiles).toEqual({});
    expect(mockSelectModel).not.toHaveBeenCalled();
  });

  it("accepts a complete matching range with a mixed-case header name", async () => {
    await attempt(206, "bytes 10-23/24");
    expect(mockStart).toHaveBeenCalledWith(pinned + "q.gguf", "10");
    expect(fetch).not.toHaveBeenCalled();
    expect(mockModels.modelFiles).toEqual({ [catalogKey]: uri });
    expect(mockSelectModel).toHaveBeenCalledWith(catalogKey);
  });

  it.each([
    ["server ignored Range", 200, undefined, 24],
    ["wrong offset", 206, "bytes 9-23/24", 24],
    ["missing range", 206, undefined, 24],
    ["malformed range", 206, "bytes broken", 24],
    ["partial tail", 206, "bytes 10-22/24", 24],
    ["wrong final length", 206, "bytes 10-23/24", 25],
  ] as const)("discards the saved offset without automatic retry for %s", async (_, status, range, size) => {
    mockFileSize = size;
    const messages = await attempt(status, range);
    expect(mockModels.modelFiles).toEqual({});
    expect(mockSelectModel).not.toHaveBeenCalled();
    expect(mockSelectProjector).not.toHaveBeenCalled();
    expect(mockRememberProjector).not.toHaveBeenCalled();
    expect(messages).toHaveBeenCalledWith("Ошибка загрузки / Download error", expect.any(String));
  });
});
