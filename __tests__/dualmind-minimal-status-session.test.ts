import { createMinimalStatusSession, MINIMAL_STATUS_REQUEST_LIMIT, MINIMAL_STATUS_ATTEMPT_LIMIT } from "../utils/dualmind-minimal-status-session";

const request = (id = "status-01", fields = {}) => JSON.stringify({ version: 1, id, action: "status.read", ...fields });

describe("minimal status session", () => {
  it("only returns the protocol version and readiness", () => {
    expect(createMinimalStatusSession(() => false)(request())).toEqual({
      id: "status-01", ok: true, data: { protocolVersion: 1, ready: false },
    });
    const unexpected = () => ({ unknownField: "synthetic-private-value" });
    const result = createMinimalStatusSession(unexpected as unknown as () => boolean)(request());
    expect(result).toEqual({ id: "status-01", ok: false, error: "status_unavailable" });
    expect(JSON.stringify(result)).not.toContain("synthetic-private-value");
  });

  it("rejects unknown fields, versions, commands and large frames", () => {
    const read = jest.fn(() => true);
    const session = createMinimalStatusSession(read);
    for (const invalid of [request("status-01", { params: {} }), request("status-01", { action: "diagnostics.read" }),
      request("status-01", { version: 2 }), ` ${" ".repeat(160)}${request()}`, "[]", "broken", null]) {
      expect(session(invalid)).toEqual({ id: null, ok: false, error: "invalid_request" });
    }
    expect(read).not.toHaveBeenCalled();
  });

  it("claims IDs before reading, including during a reentrant call", () => {
    const read = jest.fn((): boolean => {
      expect(session(request())).toEqual({ id: "status-01", ok: false, error: "duplicate_request" });
      return true;
    });
    const session = createMinimalStatusSession(read);
    expect(session(request())).toMatchObject({ ok: true });
    expect(session(request())).toMatchObject({ error: "duplicate_request" });
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("stops accepting new IDs at the session limit", () => {
    const read = jest.fn(() => true);
    const session = createMinimalStatusSession(read);
    for (let i = 0; i < MINIMAL_STATUS_REQUEST_LIMIT; i++) expect(session(request(`status-${i}`))).toMatchObject({ ok: true });
    expect(session(request("overflow"))).toMatchObject({ error: "session_limit" });
    expect(read).toHaveBeenCalledTimes(MINIMAL_STATUS_REQUEST_LIMIT);
  });
  it("accepts only canonical requests and IDs in the inclusive 8–40 range", () => {
    const session = createMinimalStatusSession(() => true);
    for (const id of ["a".repeat(7), "a".repeat(41), "valid-id😃"]) {
      expect(session(request(id))).toMatchObject({ error: "invalid_request" });
    }
    for (const frame of [request() + "\n", request().replace('"version":1', '"version":1,"version":1'),
      request().replace('"status-01"', '"sta\\u0074us-01"'), ' ' + request()]) {
      expect(session(frame)).toMatchObject({ error: "invalid_request" });
    }
    expect(session(request("a".repeat(8)))).toMatchObject({ ok: true });
    expect(session(request("b".repeat(40)))).toMatchObject({ ok: true });
  });

  it("counts invalid attempts toward the limit and doesn't call the reader afterward", () => {
    const read = jest.fn(() => true);
    const session = createMinimalStatusSession(read);
    for (let i = 0; i < MINIMAL_STATUS_ATTEMPT_LIMIT; i++) expect(session("invalid")).toMatchObject({ error: "invalid_request" });
    expect(session(request())).toEqual({ id: null, ok: false, error: "session_limit" });
    expect(read).not.toHaveBeenCalled();
  });

  it("does not serialize exceptions or retry a claimed ID after an exception", () => {
    const read = jest.fn(() => { throw new Error("synthetic-exception-data"); });
    const session = createMinimalStatusSession(read);
    expect(session(request())).toEqual({ id: "status-01", ok: false, error: "status_unavailable" });
    expect(session(request())).toMatchObject({ error: "duplicate_request" });
    expect(read).toHaveBeenCalledTimes(1);
  });
});
