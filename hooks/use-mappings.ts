import { loadLocalMessages, saveLocalMessages } from "@/utilities/local-db";
import type { MessageNode } from "message-nodes";
import { useCallback, useEffect, useRef, useState } from "react";
import type { Dispatch, SetStateAction } from "react";

type Mappings = Record<string, MessageNode<string>>;
type Update = SetStateAction<Mappings>;
type Phase = "loading" | "ready" | "failed";
const applyUpdate = (prev: Mappings, update: Update): Mappings =>
  typeof update === "function" ? update(prev) : update;

function useMappings(): [Mappings, Dispatch<Update>] {
  const [snapshot, setSnapshot] = useState<{ mappings: Mappings; dirty: boolean }>({ mappings: {}, dirty: false });
  const phase = useRef<Phase>("loading");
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
    const finish = (stored: Mappings, canPersist: boolean) => {
      if (!mounted) return;
      const savedUpdates = pending.current;
      pending.current = [];
      phase.current = canPersist ? "ready" : "failed";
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
    return () => { mounted = false; };
  }, []);

  useEffect(() => {
    if (!snapshot.dirty) return;
    const timer = setTimeout(() => {
      // A slow write must finish before the next snapshot can replace it.
      writes.current = writes.current
        .then(() => saveLocalMessages(snapshot.mappings))
        .catch(error => { console.error("Error saving mappings:", error); });
    }, 500);
    return () => clearTimeout(timer);
  }, [snapshot]);

  return [snapshot.mappings, setMappings];
}

export default useMappings;
