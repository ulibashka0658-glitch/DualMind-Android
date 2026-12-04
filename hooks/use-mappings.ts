import { loadLocalMessages, saveLocalMessages } from "@/utilities/local-db";
import type { MessageNode } from "message-nodes";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Dispatch, SetStateAction } from "react";
import { AppState } from "react-native";

type Mappings = Record<string, MessageNode<string>>;
type Update = SetStateAction<Mappings>;
type Phase = "loading" | "ready" | "failed";
export type ChatStorageStatus = "loading" | "ready" | "read-error" | "read-retrying" | "read-error-edited" | "write-error";
const applyUpdate = (prev: Mappings, update: Update): Mappings =>
  typeof update === "function" ? update(prev) : update;

// All instances share the same history database. A new mount must not read
// before an earlier instance's already queued writes have finished.
let historyIO = Promise.resolve();
function queueHistoryIO<T>(operation: () => Promise<T>): Promise<T> {
  const result = historyIO.then(operation);
  historyIO = result.then(() => undefined, () => undefined);
  return result;
}

function useMappings(): [Mappings, Dispatch<Update>, ChatStorageStatus, () => void, () => void] {
  const [snapshot, setSnapshot] = useState<{ mappings: Mappings; dirty: boolean }>({ mappings: {}, dirty: false });
  const phase = useRef<Phase>("loading");
  const [storageStatus, setStorageStatus] = useState<ChatStorageStatus>("loading");
  const mountedRef = useRef(false);
  const disposedRef = useRef(false);
  const pending = useRef<Update[]>([]);
  const editedAfterReadFailure = useRef(false);
  const retryingRead = useRef(false);

  const setMappings = useCallback((update: Update) => {
    if (disposedRef.current) return;
    if (phase.current === "loading") {
      pending.current.push(update);
      return;
    }
    const canPersist = phase.current === "ready";
    if (!canPersist) {
      // Do not rebase edits made against an unread history.
      editedAfterReadFailure.current = true;
      setStorageStatus("read-error-edited");
    }
    setSnapshot(prev => {
      const mappings = applyUpdate(prev.mappings, update);
      return mappings === prev.mappings ? prev : { mappings, dirty: canPersist };
    });
  }, []);

  useEffect(() => {
    let mounted = true;
    mountedRef.current = true;
    disposedRef.current = false;
    const finish = (stored: Mappings, canPersist: boolean) => {
      if (!mounted) return;
      const savedUpdates = pending.current;
      pending.current = [];
      phase.current = canPersist ? "ready" : "failed";
      editedAfterReadFailure.current = !canPersist && savedUpdates.length > 0;
      setStorageStatus(canPersist ? "ready" : editedAfterReadFailure.current ? "read-error-edited" : "read-error");
      // Apply early interaction to the loaded archive, not to an empty placeholder.
      setSnapshot(() => {
        const mappings = savedUpdates.reduce<Mappings>(applyUpdate, stored);
        return { mappings, dirty: canPersist && mappings !== stored };
      });
    };
    void queueHistoryIO(loadLocalMessages).then(
      stored => finish(stored, true),
      error => {
        if (!mounted) return;
        console.error("Error loading mappings; writes are disabled until history is loaded:", error);
        // Keep the UI usable, but never overwrite an unread database.
        finish({}, false);
      },
    );
    return () => {
      mounted = false;
      mountedRef.current = false;
      disposedRef.current = true;
    };
  }, []);

  useLayoutEffect(() => {
    if (!snapshot.dirty) return;
    let enqueued = false;
    const enqueue = () => {
      if (enqueued) return;
      enqueued = true;
      clearTimeout(timer);
      // A slow write must finish before the next snapshot can replace it.
      void queueHistoryIO(async () => {
        try {
          await saveLocalMessages(snapshot.mappings);
          if (mountedRef.current) setStorageStatus("ready");
        } catch (error) {
          if (mountedRef.current) setStorageStatus("write-error");
          console.error("Error saving mappings:", error);
        }
      });
    };
    const timer = setTimeout(enqueue, 500);
    const subscription = AppState.addEventListener("change", state => {
      if (state === "inactive" || state === "background") enqueue();
    });
    if (AppState.currentState === "inactive" || AppState.currentState === "background") {
      enqueue();
    }
    return () => {
      subscription.remove();
      clearTimeout(timer);
    };
  }, [snapshot]);

  const retrySave = useCallback(() => {
    // An unread archive must never be replaced with this session's local edits.
    if (phase.current !== "ready" || storageStatus !== "write-error") return;
    setSnapshot(prev => ({ ...prev, dirty: true }));
  }, [storageStatus]);

  const retryLoad = useCallback(async () => {
    if (!mountedRef.current || phase.current !== "failed" ||
        editedAfterReadFailure.current || retryingRead.current) return;
    retryingRead.current = true;
    setStorageStatus("read-retrying");
    try {
      const stored = await queueHistoryIO(loadLocalMessages);
      // The user may have started a chat while the retry was in flight.
      if (!mountedRef.current || editedAfterReadFailure.current) return;
      phase.current = "ready";
      setSnapshot({ mappings: stored, dirty: false });
      setStorageStatus("ready");
    } catch (error) {
      if (!mountedRef.current) return;
      if (!editedAfterReadFailure.current) setStorageStatus("read-error");
      console.error("Error retrying chat history read:", error);
    } finally {
      retryingRead.current = false;
    }
  }, []);

  return [snapshot.mappings, setMappings, storageStatus, retrySave, retryLoad];
}

export default useMappings;
