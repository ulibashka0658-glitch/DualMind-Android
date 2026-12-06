import { createMinimalStatusSession, MINIMAL_STATUS_REQUEST_LIMIT } from "../utils/dualmind-minimal-status-session";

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
});
