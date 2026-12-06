import { createStatusAccessSession } from "../utils/dualmind-status-access-session";

const frame = Uint8Array.from(
  '{"version":1,"id":"status-01","action":"status.read"}',
  c => c.charCodeAt(0),
);
const denied = { id: null, ok: false, error: "access_denied" };

describe("local status access gate", () => {
  it("denies without pulling any chunks if there is no grant", () => {
    const read = jest.fn(() => true);
    const iterator = jest.fn(() => [frame][Symbol.iterator]());
    const session = createStatusAccessSession(() => false, read);
    expect(session({ [Symbol.iterator]: iterator })).toEqual(denied);
    expect(iterator).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
  });

  it("rechecks the grant after a frame arrives and blocks repeats after revocation", () => {
    let granted = true;
    const read = jest.fn(() => true);
    const iterator = jest.fn(() => [frame][Symbol.iterator]());
    const session = createStatusAccessSession(() => granted, read);
    function* chunks() {
      yield frame.subarray(0, 7);
      granted = false;
      yield frame.subarray(7);
    }
    expect(session(chunks())).toEqual(denied);
    expect(session({ [Symbol.iterator]: iterator })).toEqual(denied);
    expect(iterator).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
  });

  it("fails closed if the grant check throws, including immediately before status read", () => {
    const read = jest.fn(() => true);
    const grant = jest.fn().mockReturnValueOnce(true).mockImplementation(() => { throw new Error("synthetic-policy-detail"); });
    const session = createStatusAccessSession(grant, read);
    expect(session([frame])).toEqual(denied);
    expect(session([frame])).toEqual(denied);
    expect(grant).toHaveBeenCalledTimes(3);
    expect(read).not.toHaveBeenCalled();
  });

  it("reads only after both checks pass and rejects a reentrant request", () => {
    const grant = jest.fn(() => true);
    const read = jest.fn(() => true);
    const session = createStatusAccessSession(grant, read);
    function* chunks() {
      expect(session([frame])).toEqual(denied);
      yield frame;
    }
    expect(session(chunks())).toEqual({ id: "status-01", ok: true, data: { protocolVersion: 1, ready: true } });
    expect(grant).toHaveBeenCalledTimes(3);
    expect(read).toHaveBeenCalledTimes(1);
  });
  it("discards readiness and omits the ID when the reader revokes access", () => {
    let granted = true;
    const read = jest.fn(() => {
      granted = false;
      return true;
    });
    const session = createStatusAccessSession(() => granted, read);
    expect(session([frame])).toEqual(denied);
    expect(session([frame])).toEqual(denied);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("omits a successful result if the final grant check throws", () => {
    const grant = jest.fn().mockReturnValueOnce(true).mockReturnValueOnce(true)
      .mockImplementation(() => { throw new Error("synthetic-policy-detail"); });
    const read = jest.fn(() => true);
    expect(createStatusAccessSession(grant, read)([frame])).toEqual(denied);
    expect(read).toHaveBeenCalledTimes(1);
  });
});
