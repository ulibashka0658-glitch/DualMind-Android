import { loadLocalMessages, saveLocalMessages } from "@/utilities/local-db";
import type { MessageNode } from "message-nodes";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Dispatch, SetStateAction } from "react";
import { AppState } from "react-native";

type Mappings = Record<string, MessageNode<string>>;
type Update = SetStateAction<Mappings>;
type Phase = "loading" | "ready" | "failed";
export type ChatStorageStatus = "loading" | "ready" | "read-error" | "write-error";
const applyUpdate = (prev: Mappings, update: Update): Mappings =>
  typeof update === "function" ? update(prev) : update;

function useMappings(): [Mappings, Dispatch<Update>, ChatStorageStatus, () => void] {
  const [snapshot, setSnapshot] = useState<{ mappings: Mappings; dirty: boolean }>({ mappings: {}, dirty: false });
  const phase = useRef<Phase>("loading");
  const [storageStatus, setStorageStatus] = useState<ChatStorageStatus>("loading");
  const mountedRef = useRef(false);
  const pending = useRef<Update[]>([]);
  const writes = useRef(Promise.resolve());

  const setMappings = useCallback((update: Update) => {
    if (phase.current === "loading") {
      pending.current.push(update);
      return;
    }
    const canPersist = phase.current === "ready";
    setSnapshot(prev => {
      const mappings = applyUpdate(prev.mappings, update);
      return mappings === prev.mappings ? prev : { mappings, dirty: canPersist };
    });
  }, []);

  useEffect(() => {
    let mounted = true;
    mountedRef.current = true;
    const finish = (stored: Mappings, canPersist: boolean) => {
      if (!mounted) return;
      const savedUpdates = pending.current;
      pending.current = [];
      phase.current = canPersist ? "ready" : "failed";
      setStorageStatus(canPersist ? "ready" : "read-error");
      // Apply early interaction to the loaded archive, not to an empty placeholder.
      setSnapshot(() => {
        const mappings = savedUpdates.reduce<Mappings>(applyUpdate, stored);
        return { mappings, dirty: canPersist && mappings !== stored };
      });
    };
    void loadLocalMessages().then(
      stored => finish(stored, true),
      error => {
        if (!mounted) return;
        console.error("Error loading mappings; changes will not be saved in this session:", error);
        // Keep the UI usable, but never overwrite an unread database.
        finish({}, false);
      },
    );
    return () => { mounted = false; mountedRef.current = false; };
  }, []);

  useLayoutEffect(() => {
    if (!snapshot.dirty) return;
    let enqueued = false;
    const enqueue = () => {
      if (enqueued) return;
      enqueued = true;
      clearTimeout(timer);
      // A slow write must finish before the next snapshot can replace it.
      writes.current = writes.current.then(async () => {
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

  return [snapshot.mappings, setMappings, storageStatus, retrySave];
}

export default useMappings;
