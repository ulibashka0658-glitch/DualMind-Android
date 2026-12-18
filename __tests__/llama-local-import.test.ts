import { connectLlama, pickModelFile, pickProjectorFile } from "@/context/language-model/llama";

const mockPick = jest.fn();
const mockRead = jest.fn();
const mockMove = jest.fn();
const mockInfo = jest.fn();
const mockInit = jest.fn();

jest.mock("expo-document-picker", () => ({ getDocumentAsync: () => mockPick() }));
jest.mock("expo-file-system/legacy", () => ({
  documentDirectory: "file:///test/",
  EncodingType: { Base64: "base64" },
  readAsStringAsync: (...args: unknown[]) => mockRead(...args),
  makeDirectoryAsync: async () => {},
  getInfoAsync: async () => ({ exists: false }),
  moveAsync: (args: unknown) => mockMove(args),
}));
jest.mock("llama.rn", () => ({
  loadLlamaModelInfo: (uri: string) => mockInfo(uri),
  initLlama: () => mockInit(),
}));

const uri = "file:///test/model.gguf";
const settings = {
  modelKey: "test", modelFiles: { test: uri }, headers: {}, parameters: {}, projectorFiles: {},
};
const prefix = Buffer.alloc(24);
prefix.write("GGUF");
prefix.writeUInt32LE(3, 4);

function supply(data: Buffer) {
  mockRead.mockImplementation(async (_uri, { position, length }) =>
    data.subarray(position, position + length).toString("base64"));
}

beforeEach(() => {
  jest.resetAllMocks();
  globalThis.alert = jest.fn();
  mockPick.mockResolvedValue({ assets: [{ uri, name: "model.gguf" }] });
  supply(prefix);
});
afterEach(() => { Reflect.deleteProperty(globalThis, "alert"); });

it.each([4, 23])("rejects a %i-byte GGUF before importing or loading it", async size => {
  supply(prefix.subarray(0, size));
  expect(await pickModelFile({})).toBeUndefined();
  expect(await pickProjectorFile({})).toBeUndefined();
  expect(await connectLlama(settings)).toBeUndefined();
  expect(mockMove).not.toHaveBeenCalled();
  expect(mockInfo).not.toHaveBeenCalled();
  expect(mockInit).not.toHaveBeenCalled();
});

it("checks only the fixed 24-byte prefix on local import", async () => {
  expect(await pickModelFile({})).toBeDefined();
  expect(await pickProjectorFile({})).toBeDefined();
  expect(mockRead).toHaveBeenCalledWith(uri, { encoding: "base64", position: 0, length: 24 });
  expect(mockMove).toHaveBeenCalledTimes(2);
});

it("refuses a saved truncated GGUF projector before initializing llama", async () => {
  mockRead.mockResolvedValueOnce(prefix.toString("base64"))
    .mockResolvedValueOnce(prefix.subarray(0, 23).toString("base64"))
    .mockResolvedValueOnce("");
  mockInfo.mockResolvedValue({});
  expect(await connectLlama({
    ...settings, projectorKey: "test", projectorFiles: { test: "file:///test/projector.gguf" },
  })).toBeUndefined();
  expect(mockInit).not.toHaveBeenCalled();
});

it("rejects an invalid signature or a failed read without moving the model", async () => {
  supply(Buffer.alloc(24));
  expect(await pickModelFile({})).toBeUndefined();
  mockRead.mockRejectedValueOnce(new Error("Unavailable"));
  expect(await pickModelFile({})).toBeUndefined();
  expect(mockMove).not.toHaveBeenCalled();
});

it("keeps .mmproj projectors independent of GGUF validation", async () => {
  mockPick.mockResolvedValue({ assets: [{ uri: "file:///test/vision.mmproj", name: "vision.mmproj" }] });
  expect(await pickProjectorFile({})).toBeDefined();
  expect(mockRead).not.toHaveBeenCalled();
});

it("accepts a prefix split across two short Android reads", async () => {
  mockRead.mockResolvedValueOnce(prefix.subarray(0, 4).toString("base64"));
  expect(await pickModelFile({})).toBeDefined();
  expect(mockRead).toHaveBeenNthCalledWith(2, uri, { encoding: "base64", position: 4, length: 20 });
});

it("stops when the reader makes no progress", async () => {
  mockRead.mockResolvedValue("");
  expect(await pickProjectorFile({})).toBeUndefined();
  expect(mockRead).toHaveBeenCalledTimes(1);
  expect(mockMove).not.toHaveBeenCalled();
});
