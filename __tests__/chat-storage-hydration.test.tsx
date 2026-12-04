import { AppState } from "react-native";
import type { AppStateStatus } from "react-native";
import { act, renderHook } from "@testing-library/react-native";
import { loadLocalMessages, saveLocalMessages } from "@/utilities/local-db";
import useMappings from "@/hooks/use-mappings";

jest.mock("@/utilities/local-db", () => ({
  loadLocalMessages: jest.fn(),
  saveLocalMessages: jest.fn(),
}));

const load = jest.mocked(loadLocalMessages);
const save = jest.mocked(saveLocalMessages);
const stored = { archived: { id: "archived", role: "system", root: "archived", content: "", metadata: { archived: true } } };
const data = { active: { id: "active", role: "user", root: "active", content: "test" } };
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((a, b) => { resolve = a; reject = b; });
  return { promise, resolve, reject };
}
async function advance(ms: number) {
  await act(async () => { jest.advanceTimersByTime(ms); });
}

beforeEach(() => {
  jest.useFakeTimers();
  load.mockReset();
  save.mockReset().mockResolvedValue(undefined);
});
afterEach(() => { jest.useRealTimers(); });

test("slow hydration never saves an empty snapshot and preserves the archive with early edits", async () => {
  const wait = deferred<typeof stored>();
  load.mockReturnValue(wait.promise);
  const { result } = renderHook(useMappings);
  act(() => { result.current[1](prev => ({ ...prev, ...data })); });
  await advance(1000);
  expect(save).not.toHaveBeenCalled();
  expect(result.current[2]).toBe("loading");
  await act(async () => { wait.resolve(stored); });
  expect(result.current[2]).toBe("ready");
  expect(result.current[0]).toEqual({ ...stored, ...data });
  await advance(500);
  expect(save).toHaveBeenCalledTimes(1);
  expect(save).toHaveBeenCalledWith({ ...stored, ...data });
});

test("failed hydration does not overwrite the database even after an edit", async () => {
  const error = jest.spyOn(console, "error").mockImplementation(() => {});
  try {
    load.mockRejectedValue(new Error("storage unavailable"));
    const { result } = renderHook(useMappings);
    await act(async () => {});
    act(() => { result.current[1](data); });
    expect(result.current[0]).toEqual(data);
    expect(result.current[2]).toBe("read-error-edited");
    act(() => { result.current[3](); });
    await advance(1000);
    expect(save).not.toHaveBeenCalled();
  } finally { error.mockRestore(); }
});

test("a later write waits for a pending snapshot", async () => {
  const first = deferred<void>();
  load.mockResolvedValue(stored);
  save.mockReturnValueOnce(first.promise);
  const { result } = renderHook(useMappings);
  await act(async () => {});
  await advance(500);
  expect(save).not.toHaveBeenCalled();

  act(() => { result.current[1](prev => ({ ...prev, ...data })); });
  await advance(500);
  expect(save).toHaveBeenCalledTimes(1);
  act(() => { result.current[1](stored); });
  await advance(500);
  expect(save).toHaveBeenCalledTimes(1);

  await act(async () => { first.resolve(undefined); });
  expect(save).toHaveBeenCalledTimes(2);
  expect(save).toHaveBeenLastCalledWith(stored);
});

test("surfaces a write failure until a later snapshot saves successfully", async () => {
  const error = jest.spyOn(console, "error").mockImplementation(() => {});
  try {
    load.mockResolvedValue(stored);
    save.mockRejectedValueOnce(new Error("storage full"));
    const { result } = renderHook(useMappings);
    await act(async () => {});
    act(() => { result.current[1](prev => ({ ...prev, ...data })); });
    await advance(500);
    expect(result.current[2]).toBe("write-error");
    act(() => { result.current[1](stored); });
    await advance(500);
    expect(result.current[2]).toBe("ready");
  } finally { error.mockRestore(); }
});

test("backgrounding flushes the latest chat snapshot once, without waiting for the debounce", async () => {
  let onState: ((state: AppStateStatus) => void) | undefined;
  const originalListen = AppState.addEventListener;
  // The RN preset already supplies a Jest mock. mockRestore() would reset
  // its implementation, leaving later hooks without a subscription.
  AppState.addEventListener = (_event, listener) => {
    onState = listener;
    return { remove: jest.fn() };
  };
  const originalState = AppState.currentState;
  AppState.currentState = "active";
  try {
    load.mockResolvedValue(stored);
    const { result, unmount } = renderHook(useMappings);
    await act(async () => {});
    act(() => { result.current[1](prev => ({ ...prev, ...data })); });
    await advance(20);
    expect(save).not.toHaveBeenCalled();
    await act(async () => {
      onState?.("inactive");
      onState?.("background");
    });
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith({ ...stored, ...data });
    await advance(500);
    expect(save).toHaveBeenCalledTimes(1);
    unmount();
  } finally {
    AppState.currentState = originalState;
    AppState.addEventListener = originalListen;
  }
});


test("retry saves the same latest snapshot without editing and retains the error on a second failure", async () => {
  const error = jest.spyOn(console, "error").mockImplementation(() => {});
  try {
    load.mockResolvedValue(stored);
    save.mockRejectedValueOnce(new Error("storage full")).mockRejectedValueOnce(new Error("still full"));
    const { result } = renderHook(useMappings);
    await act(async () => {});
    act(() => { result.current[1](prev => ({ ...prev, ...data })); });
    await advance(500);
    expect(result.current[2]).toBe("write-error");

    act(() => { result.current[3](); });
    await advance(500);
    expect(result.current[2]).toBe("write-error");
    act(() => { result.current[3](); });
    await advance(500);

    expect(result.current[2]).toBe("ready");
    expect(save.mock.calls).toEqual(Array(3).fill([{ ...stored, ...data }]));
  } finally { error.mockRestore(); }
});

test("a clean session can retry loading without saving over the archive", async () => {
  const error = jest.spyOn(console, "error").mockImplementation(() => {});
  try {
    load.mockRejectedValueOnce(new Error("storage busy"));
    load.mockResolvedValueOnce(stored);
    const { result } = renderHook(useMappings);
    await act(async () => {});
    expect(result.current[2]).toBe("read-error");
    await act(async () => { result.current[4](); result.current[4](); });
    expect(load).toHaveBeenCalledTimes(2);
    expect(result.current[0]).toEqual(stored);
    expect(result.current[2]).toBe("ready");
    await advance(500);
    expect(save).not.toHaveBeenCalled();
  } finally { error.mockRestore(); }
});

test("edits during a read retry stay in memory and are not written over the archive", async () => {
  const error = jest.spyOn(console, "error").mockImplementation(() => {});
  try {
    const retry = deferred<typeof stored>();
    load.mockRejectedValueOnce(new Error("storage busy"));
    load.mockReturnValueOnce(retry.promise);
    const { result } = renderHook(useMappings);
    await act(async () => {});
    act(() => { result.current[4](); });
    expect(result.current[2]).toBe("read-retrying");
    act(() => { result.current[1](data); });
    await act(async () => { retry.resolve(stored); });
    expect(result.current[0]).toEqual(data);
    expect(result.current[2]).toBe("read-error-edited");
    await act(async () => { result.current[4](); });
    expect(load).toHaveBeenCalledTimes(2);
    await advance(500);
    expect(save).not.toHaveBeenCalled();
  } finally { error.mockRestore(); }
});

test("late callbacks from an unmounted history cannot update the reopened archive", async () => {
  load.mockResolvedValue(stored);
  const old = renderHook(useMappings);
  await act(async () => {});
  const dispatch = old.result.current[1];
  const lateUpdate = jest.fn(() => data);
  old.unmount();

  const reopened = renderHook(useMappings);
  await act(async () => {});
  await act(async () => { await Promise.resolve(); dispatch(lateUpdate); });
  await advance(500);

  expect(lateUpdate).not.toHaveBeenCalled();
  expect(reopened.result.current[0]).toEqual(stored);
  expect(save).not.toHaveBeenCalled();
});

test("reopening waits for the old history's in-flight and queued writes before loading", async () => {
  const firstWrite = deferred<void>();
  let persisted: Parameters<typeof saveLocalMessages>[0] = stored;
  load.mockImplementation(async () => persisted);
  save.mockImplementationOnce(async snapshot => {
    await firstWrite.promise;
    persisted = snapshot;
  }).mockImplementation(async snapshot => {
    persisted = snapshot;
  });

  const previous = renderHook(useMappings);
  await act(async () => {});
  act(() => { previous.result.current[1](prev => ({ ...prev, ...data })); });
  await advance(500);
  expect(save).toHaveBeenCalledTimes(1);

  const changed = { ...data.active, content: "latest" };
  act(() => { previous.result.current[1](prev => ({ ...prev, active: changed })); });
  await advance(500);
  previous.unmount();

  const reopened = renderHook(useMappings);
  await act(async () => {});
  expect(reopened.result.current[2]).toBe("loading");
  expect(load).toHaveBeenCalledTimes(1);
  expect(save).toHaveBeenCalledTimes(1);

  await act(async () => { firstWrite.resolve(undefined); });
  expect(save).toHaveBeenCalledTimes(2);
  expect(load).toHaveBeenCalledTimes(2);
  expect(reopened.result.current[0]).toEqual({ ...stored, active: changed });
  expect(reopened.result.current[2]).toBe("ready");
});
