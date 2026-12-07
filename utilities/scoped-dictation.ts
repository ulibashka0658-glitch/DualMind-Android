type Phase = "permission" | "requested" | "accepted" | "recording" | "draining" | "discarding";
type Permission = { granted: boolean; canAskAgain: boolean };
type Port = {
  nextId(): string;
  getPermissions(): Promise<Permission>;
  requestPermissions(): Promise<Permission>;
  start(id: string): void;
  stop(id: string): void;
  cancel(id: string): void;
};
type Sink = {
  phase(state: Phase | "idle"): void;
  result(text: string, final: boolean): void;
};

export function createScopedDictation(port: Port, sink: Sink) {
  let active: { id: string; phase: Phase } | null = null;
  let disposed = false;
  function set(phase: Phase) {
    if (!active) return;
    active.phase = phase;
    sink.phase(phase);
  }
  function finish() { active = null; sink.phase("idle"); }

  async function begin() {
    if (disposed || active) return false;
    const run = { id: port.nextId(), phase: "permission" as Phase };
    active = run;
    sink.phase("permission");
    try {
      let permission = await port.getPermissions();
      if (active !== run) return false;
      if (!permission.granted && permission.canAskAgain) {
        permission = await port.requestPermissions();
        if (active !== run) return false;
      }
      if (!permission.granted) { finish(); return false; }
    } catch { if (active === run) finish(); return false; }
    set("requested");
    try { port.start(run.id); }
    catch {
      // The command might have crossed the bridge before an exception.
      if (active === run) cancel();
      return false;
    }
    return true;
  }

  function cancel() {
    const run = active;
    if (!run || run.phase === "discarding") return;
    if (run.phase === "permission") { finish(); return; }
    set("discarding");
    try { port.cancel(run.id); } catch { /* Wait for owned close or explicit reset. */ }
  }

  function stop() {
    const run = active;
    if (!run || run.phase !== "recording") return;
    set("draining");
    try { port.stop(run.id); } catch { cancel(); }
  }

  function send(submit: () => void) {
    if (!active || active.phase !== "recording") return false;
    cancel(); // Suppress late callbacks synchronously, before submitting.
    submit();
    return true;
  }

  function receive(value: unknown) {
    if (!value || typeof value !== "object" || disposed || !active) return;
    const event = value as {version?: unknown; id?: unknown; kind?: unknown; detail?: unknown};
    if (event.version !== 1 || event.id !== active.id) return;
    if (event.kind === "accepted" && active.phase === "requested") set("accepted");
    else if (event.kind === "started" && active.phase === "accepted") set("recording");
    else if (event.kind === "rejected" && (active.phase === "requested" || active.phase === "discarding")) finish();
    else if (event.kind === "closed" && active.phase !== "permission" && active.phase !== "requested") finish();
    else if (event.kind === "fault" && active.phase !== "permission" && active.phase !== "requested") set("discarding");
    else if (event.kind === "result" && (active.phase === "recording" || active.phase === "draining") &&
             event.detail && typeof event.detail === "object") {
      const detail = event.detail as { isFinal?: unknown; results?: unknown };
      if (typeof detail.isFinal !== "boolean" || !Array.isArray(detail.results)) return;
      const transcript: unknown = detail.results[0]?.transcript;
      if (typeof transcript !== "string" || !transcript.trim()) return;
      if (active.phase === "draining") {
        if (!detail.isFinal) return;
        set("discarding");
      }
      sink.result(transcript, detail.isFinal);
    }
  }

  function dispose() {
    const run = active;
    disposed = true;
    active = null;
    if (run && run.phase !== "permission") {
      try { port.cancel(run.id); } catch { /* Component already unmounted. */ }
    }
  }
  return { begin, receive, stop, cancel, send, dispose };
}
