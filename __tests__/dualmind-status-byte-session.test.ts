import { createStatusByteSession } from "../utils/dualmind-status-byte-session";
import { MINIMAL_STATUS_ATTEMPT_LIMIT } from "../utils/dualmind-minimal-status-session";

const frame = Uint8Array.from(
  '{"version":1,"id":"status-01","action":"status.read"}',
  c => c.charCodeAt(0),
);

describe("local status byte framing", () => {
  it("reads a valid frame split across chunks and still rejects a repeated ID", () => {
    const read = jest.fn(() => true);
    const session = createStatusByteSession(read);
    expect(session([frame.subarray(0, 7), frame.subarray(7)])).toEqual({
      id: "status-01", ok: true, data: { protocolVersion: 1, ready: true },
    });
    expect(session([frame])).toMatchObject({ error: "duplicate_request" });
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("stops a split oversized frame before pulling more data or reading status", () => {
    const read = jest.fn(() => true);
    const next = jest.fn();
    const closed = jest.fn();
    function* chunks() {
      try {
        yield new Uint8Array(100);
        yield new Uint8Array(61);
        next();
      } finally { closed(); }
    }
    expect(createStatusByteSession(read)(chunks())).toMatchObject({ error: "invalid_request" });
    expect(next).not.toHaveBeenCalled();
    expect(closed).toHaveBeenCalledTimes(1);
    expect(read).not.toHaveBeenCalled();
  });

  it("counts empty frames, invalid bytes and interrupted input against the attempt budget", () => {
    const read = jest.fn(() => true);
    const session = createStatusByteSession(read);
    function* interrupted(): Generator<Uint8Array> {
      yield frame.subarray(0, 7);
      throw new Error("synthetic read failure");
    }
    expect(session([])).toMatchObject({ error: "invalid_request" });
    expect(session(interrupted())).toMatchObject({ error: "invalid_request" });
    for (let i = 2; i < MINIMAL_STATUS_ATTEMPT_LIMIT; i++) {
      expect(session([Uint8Array.of(255)])).toMatchObject({ error: "invalid_request" });
    }
    expect(session([frame])).toMatchObject({ error: "session_limit" });
    expect(read).not.toHaveBeenCalled();
  });
  it("does not obtain or advance an iterator after exhausting attempts", () => {
    const read = jest.fn(() => true);
    const session = createStatusByteSession(read);
    for (let i = 0; i < MINIMAL_STATUS_ATTEMPT_LIMIT; i++) session([]);
    const next = jest.fn(() => ({ done: true as const, value: undefined }));
    const iterator = jest.fn(() => ({ next }));
    expect(session({ [Symbol.iterator]: iterator })).toMatchObject({ error: "session_limit" });
    expect(iterator).not.toHaveBeenCalled();
    expect(next).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
  });

  it("rejects reentry during iteration without reading nested chunks", () => {
    const read = jest.fn(() => true);
    const session = createStatusByteSession(read);
    const iterator = jest.fn(() => [frame][Symbol.iterator]());
    function* outer() {
      expect(session({ [Symbol.iterator]: iterator })).toMatchObject({ error: "frame_busy" });
      yield frame;
    }
    expect(session(outer())).toMatchObject({ ok: true });
    expect(iterator).not.toHaveBeenCalled();
    expect(read).toHaveBeenCalledTimes(1);
    for (let i = 2; i < MINIMAL_STATUS_ATTEMPT_LIMIT; i++) expect(session([])).toMatchObject({ error: "invalid_request" });
    expect(session([frame])).toMatchObject({ error: "session_limit" });
  });
});
