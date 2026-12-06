import { createSingleUseStatusGrant } from "../utils/dualmind-status-grant";

const frame = Uint8Array.from(
  '{"version":1,"id":"status-01","action":"status.read"}',
  c => c.charCodeAt(0),
);
const denied = { id: null, ok: false, error: "access_denied" };

describe("one-use local status grant", () => {
  it("binds the approval to the same peer and will not open a second or reconnected session", () => {
    const peer = {};
    const read = jest.fn(() => true);
    const grant = createSingleUseStatusGrant(peer, () => 10, 100);
    expect(grant.open({}, read)).toBeNull();
    const session = grant.open(peer, read);
    expect(session?.receive([frame])).toMatchObject({ ok: true });
    expect(grant.open(peer, read)).toBeNull();
    session?.close();
    expect(grant.open(peer, read)).toBeNull();
    expect(session?.receive([frame])).toEqual(denied);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("invalidates both an unused permission and an already open one", () => {
    const peer = {};
    const read = jest.fn(() => true);
    const unopened = createSingleUseStatusGrant(peer, () => 0, 100);
    unopened.revoke();
    expect(unopened.open(peer, read)).toBeNull();
    const opened = createSingleUseStatusGrant(peer, () => 0, 100);
    const session = opened.open(peer, read);
    opened.revoke();
    expect(session?.receive([frame])).toEqual(denied);
    expect(opened.open(peer, read)).toBeNull();
    expect(read).not.toHaveBeenCalled();
  });

  it("expires at the exact deadline and fails closed on a backwards or throwing clock", () => {
    const peer = {};
    const read = jest.fn(() => true);
    let elapsed = 10;
    const timed = createSingleUseStatusGrant(peer, () => elapsed, 100);
    const session = timed.open(peer, read);
    elapsed = 110;
    expect(session?.receive([frame])).toEqual(denied);
    const regressed = createSingleUseStatusGrant(peer, () => elapsed, 100);
    elapsed = 109;
    expect(regressed.open(peer, read)).toBeNull();
    elapsed = 120;
    expect(regressed.open(peer, read)).toBeNull();
    const throwing = createSingleUseStatusGrant(peer, () => { throw new Error("clock error"); }, 100);
    expect(throwing.open(peer, read)).toBeNull();
    expect(read).not.toHaveBeenCalled();
  });
});
