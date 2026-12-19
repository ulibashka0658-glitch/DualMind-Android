import { requireGGUFHeader } from "@/utils/gguf-header";
import { MaterialIconButton } from "@/components/buttons/icon-button";
import Dropdown from "@/components/dropdowns/dropdown";
import { useLLM, useSystem } from "@/context";
import { catalogNativeKey, forgetCatalogNativeTransfers, prepareCatalogNativeTransfer } from "@/utilities/catalog-native-transfers";
import { importedModelDeletion } from "@/utilities/imported-model-deletion";
import { nativeDownloads, nativeDownloaderAvailable } from "@/utils/dualmind-native-download";
import HuggingfaceModelsRaw from "@/models.json";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as FileSystem from 'expo-file-system/legacy';
import { useEffect, useMemo, useRef, useState } from "react";
import { Alert, Platform, ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

interface HuggingfaceModel {
  id: string;
  name: string;
  repo: string;
  branch: string;
  parameters: number;
  tags: Record<string, string | Array<string> | undefined>;
}

const HuggingfaceModels = HuggingfaceModelsRaw as Array<HuggingfaceModel>;

const activeTransfers = new Set<string>();

// Expo Android appends the response body on resume, even when the server ignores Range.
// Only accept a single range extending the saved partial to the end of the file.
function completesAndroidRange(headers: Record<string, string>, offset: number, size: number) {
  const ranges = Object.entries(headers).filter(([key]) => key.toLowerCase() === "content-range");
  if (ranges.length !== 1 || !Number.isSafeInteger(size) || size <= offset) return false;
  const match = /^bytes (\d+)-(\d+)\/(\d+)$/i.exec(ranges[0][1].trim());
  return match !== null && Number(match[1]) === offset &&
    Number(match[2]) === size - 1 && Number(match[3]) === size;
}

const resumeKey = (url: string, path: string) => `dualmind-resume:${url}:${path}`;
const validRevision = (value: unknown): value is string =>
  typeof value === "string" && /^[0-9a-f]{40}$/i.test(value);

async function catalogRevision(repo: string, branch: string) {
  if (validRevision(branch)) return branch;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);
  try {
    const response = await fetch(
      `https://huggingface.co/api/models/${repo}/revision/${encodeURIComponent(branch)}?expand=sha`,
      { signal: controller.signal },
    );
    if (response.ok) {
      const { sha } = await response.json();
      if (validRevision(sha)) return sha;
    }
  } catch {
    // Metadata can be unavailable while a full download still works.
  } finally {
    clearTimeout(timeout);
  }
}

async function refuseResume(key: string): Promise<never> {
  await AsyncStorage.removeItem(key);
  throw new Error("Не удалось продолжить загрузку. Нажмите «Скачать», чтобы начать заново.");
}

// Resolve both files before starting either. A paused projector may belong to
// an older commit even when the main model needs a fresh transfer.
async function androidPlan(repo: string, branch: string, files: [string, string][]) {
  let revision: string | undefined;
  const offsets = new Map<string, string>();
  for (const [url, path] of files) {
    const key = resumeKey(url, path);
    const saved = await AsyncStorage.getItem(key);
    if (saved === null) continue;
    let record;
    try {
      record = JSON.parse(saved);
    } catch {
      return refuseResume(key);
    }
    const offset = record?.offset;
    const info = await FileSystem.getInfoAsync(path);
    if (!validRevision(record?.revision) || (revision && revision !== record.revision) ||
        typeof offset !== "string" || !info.exists || info.isDirectory ||
        !Number.isSafeInteger(info.size) || info.size <= 0 || String(info.size) !== offset) {
      return refuseResume(key);
    }
    revision = record.revision;
    offsets.set(key, offset);
  }
  return { revision: revision ?? await catalogRevision(repo, branch), offsets };
}

function ModelDownload({ source }: { source: HuggingfaceModel }) {
  const { modelFiles, setModelFiles, modelKey, setModelKey, projectorFiles, setProjectorFiles, projectorKey, setProjectorKey, busy } = useLLM();
  const { colorScheme } = useSystem();
  const { id, name, repo, branch, tags } = source;

  const pauseRequested = useRef(false);
  const pausePending = useRef<Promise<void> | null>(null);
  const [isDownloading, setIsDownloading] = useState(false);
  const [progress, setProgress] = useState<FileSystem.DownloadProgressData | undefined>(undefined);
  const [projectorProgress, setProjectorProgress] = useState<FileSystem.DownloadProgressData | undefined>(undefined);
  const [tag, setTag] = useState<string>(Object.keys(tags)[0]);

  // Holds the active download even across re-renders
  const activeJob = useRef<{
    job: FileSystem.DownloadResumable;
    storageKey: string;
    android: boolean;
    revision?: string;
    canSave: boolean;
  } | null>(null);

  // Prevent setState after navigate-away / unmount
  const mountedRef = useRef(true);

  // Track which model/tag the ref is currently downloading
  const activeKeyRef = useRef<string | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      // IMPORTANT: we do NOT cancel here, because you want it to keep going.
      // Just stop UI updates.
    };
  }, []);

  const currentKey = useMemo(() => `${id}:${tag}`, [id, tag]);

  const modelFileName = useMemo(() => Array.isArray(tags[tag]) ? tags[tag][0] : tags[tag], [tags, tag]);
  const modelUrl = useMemo(() => `https://huggingface.co/${repo}/resolve/${branch}/${modelFileName}`, [repo, branch, modelFileName]);
  const modelFilePath = useMemo(() => `${FileSystem.documentDirectory}${modelFileName}`, [modelFileName]);

  const projectorFileName = useMemo(() => Array.isArray(tags[tag]) ? tags[tag][1] : undefined, [tags, tag]);
  const projectorUrl = useMemo(() => projectorFileName ? `https://huggingface.co/${repo}/resolve/${branch}/${projectorFileName}` : undefined, [repo, branch, projectorFileName]);
  const useNative = nativeDownloaderAvailable();
  // Different catalog entries share filenames such as mmproj-BF16.gguf.
  const prefix = !useNative && Platform.OS === "android" ? `${id}-${tag}-` : "";
  const projectorFilePath = projectorFileName
    ? `${FileSystem.documentDirectory}${prefix}${projectorFileName}` : undefined;

  const downloaded = !!modelFiles?.[currentKey] && (!projectorFileName || !!projectorFiles?.[currentKey]);

  const [restartOnStop, setRestartOnStop] = useState(false);
  const [nativeStatus, setNativeStatus] = useState("");
  const downloadModel = async (reattach = false) => {
    const selectionAtStart = latestCatalog.current;
    if (downloaded || selectionAtStart.currentKey !== currentKey) return;

    if (activeKeyRef.current || activeTransfers.has(modelFilePath) || (projectorFilePath && activeTransfers.has(projectorFilePath))) return;
    if (!FileSystem.documentDirectory || !modelFileName || !setModelFiles || !setModelKey) {
      Alert.alert("Ошибка загрузки / Download error", "Model storage unavailable");
      return;
    }
    activeKeyRef.current = currentKey;
    activeTransfers.add(modelFilePath);
    if (projectorFilePath) activeTransfers.add(projectorFilePath);
    pauseRequested.current = false;
    setIsDownloading(true);
    try {
      const files: [string, string][] = [[modelUrl, modelFilePath]];
      if (projectorUrl && projectorFilePath) files.push([projectorUrl, projectorFilePath]);
      const plan = !useNative && Platform.OS === "android"
        ? await androidPlan(repo, branch, files) : undefined;
      const transfer = async (url: string, path: string, update: (p: FileSystem.DownloadProgressData) => void, projector = false) => {
        if (useNative) {
          const filename = url.slice(url.lastIndexOf("/") + 1);
          const key = await prepareCatalogNativeTransfer(nativeDownloads.enqueue, currentKey, url, filename, projector, reattach);
          while (true) {
            // Keep observing Android DownloadManager after this screen unmounts.
            // Context setters remain valid; only local UI updates require mountedRef.
            const snapshot = await nativeDownloads.query(key);
            if (!snapshot && reattach && !projector) return undefined;
            if (!snapshot || snapshot.state === "failed" || snapshot.state === "unknown") {
              throw new Error("Android download failed: " + (snapshot?.reason ?? "missing record"));
            }
            if (mountedRef.current) {
              update({ totalBytesWritten: snapshot.bytes, totalBytesExpectedToWrite: snapshot.total ?? 0 });
              setNativeStatus(snapshot.state === "completed" ? "Импорт модели..." : snapshot.state === "waiting" ? "Ожидание сети..." : "");
            }
            if (snapshot.state === "completed") return nativeDownloads.importCompleted(key);
            await new Promise<void>(resolve => setTimeout(resolve, 1000));
          }
        }
        const storageKey = resumeKey(url, path);
        let resumeData = plan?.offsets.get(storageKey);
        if (!plan) {
          // iOS resume data is opaque.
          const saved = await AsyncStorage.getItem(storageKey);
          const existing = await FileSystem.getInfoAsync(path);
          if (saved && existing.exists && !existing.isDirectory && existing.size) resumeData = saved;
        }
        const androidResume = !!plan && !!resumeData;
        const offset = Number(resumeData);
        const target = plan?.revision ? url.replace(`/resolve/${branch}/`, `/resolve/${plan.revision}/`) : url;
        const job = FileSystem.createDownloadResumable(target, path, {}, p => {
          const active = activeJob.current;
          if (!active || active.job !== job || pauseRequested.current) return;
          if (plan?.revision && !androidResume && !active.canSave && p.totalBytesWritten > 0) {
            active.canSave = true;
            if (mountedRef.current) setRestartOnStop(false);
          }
          if (mountedRef.current) update(p);
        }, resumeData);
        activeJob.current = { job, storageKey, android: !!plan, revision: plan?.revision, canSave: !plan };
        if (mountedRef.current) setRestartOnStop(!!plan);
        const result = await (resumeData ? job.resumeAsync() : job.downloadAsync());
        activeJob.current = null;
        if (pauseRequested.current && !result) return undefined;
        if (androidResume && result && result.status !== 206) return refuseResume(storageKey);
        if (!result || (result.status !== 200 && !(resumeData && result.status === 206))) throw new Error("Download HTTP status: " + (result?.status ?? "no result"));
        const info = await FileSystem.getInfoAsync(result.uri);
        if (!info.exists || info.isDirectory || !info.size) {
          if (androidResume) return refuseResume(storageKey);
          throw new Error("Downloaded file missing or empty");
        }
        if (androidResume && !completesAndroidRange(result.headers ?? {}, offset, info.size)) {
          return refuseResume(storageKey);
        }
        // The appended bytes invalidate the old offset even if the GGUF check fails.
        if (androidResume) await AsyncStorage.removeItem(storageKey);
        await requireGGUFHeader(result.uri, info.size);
        if (!androidResume) await AsyncStorage.removeItem(storageKey);
        return result.uri;
      };
      const uri = await transfer(modelUrl, modelFilePath, setProgress);
      if (!uri || pauseRequested.current) return;
      let hasProjector = false;
      if (projectorUrl && projectorFilePath) {
        if (!setProjectorFiles || !setProjectorKey) throw new Error("Projector storage unavailable");
        const projectorUri = await transfer(projectorUrl, projectorFilePath, setProjectorProgress, true);
        if (!projectorUri || pauseRequested.current) return;
        setProjectorFiles(prev => ({ ...prev, [currentKey]: projectorUri }));
        hasProjector = true;
      }
      setModelFiles(prev => ({ ...prev, [currentKey]: uri }));

      // Restoring a download only repopulates the library. It is not a request
      // to replace the user's active model or its projector.
      if (!reattach && mountedRef.current) {
        const selection = latestCatalog.current;
        if (!selection.busy && selection.currentKey === currentKey &&
            selection.modelKey === selectionAtStart.modelKey &&
            selection.projectorKey === selectionAtStart.projectorKey) {
          setProjectorKey?.(hasProjector ? currentKey : undefined);
          setModelKey(currentKey);
        }
        Alert.alert("Файл скачан / File downloaded", name + " " + tag);
      }
    } catch (error) {
      console.error("Download failed:", error);
      if (mountedRef.current) Alert.alert("Ошибка загрузки / Download error", error instanceof Error ? error.message.replace(/https?:\/\/\S+/g, "[URL]") : "Unknown error");
    } finally {
      await pausePending.current;
      activeJob.current = null;
      activeKeyRef.current = null;
      activeTransfers.delete(modelFilePath);
      if (projectorFilePath) activeTransfers.delete(projectorFilePath);
      if (mountedRef.current) {
        setIsDownloading(false);
        setProgress(undefined);
        setProjectorProgress(undefined);
        setNativeStatus("");
      }
    }
  };

  // Reattach only to an existing Android job; never start a new model on mount.
  useEffect(() => {
    if (!useNative || downloaded || isDownloading || !modelFileName) return;
    let alive = true;
    const restore = async () => {
      const key = catalogNativeKey(currentKey, modelUrl);
      const snapshot = await nativeDownloads.query(key);
      if (alive && snapshot && ["pending", "running", "waiting", "completed"].includes(snapshot.state)) {
        void downloadModel(true);
      }
    };
    void restore().catch(error => console.error("Download restoration failed:", error));
    return () => { alive = false; };
    // Reattach when opening this card or changing the selected quantization.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [useNative, downloaded, currentKey, modelUrl, modelFileName]);

  const pauseDownload = async () => {
    const active = activeJob.current;
    if (!active || pauseRequested.current) return;
    const { job, storageKey, android, revision, canSave } = active;
    pauseRequested.current = true;
    let finishPause!: () => void;
    pausePending.current = new Promise<void>(resolve => { finishPause = resolve; });
    try {
      const state = await job.pauseAsync();
      // Expo can append an HTTP 200 error or full body before exposing the
      // status. A second pause cannot prove the appended range was valid.
      if (android && (!revision || !canSave || !state.resumeData)) {
        await AsyncStorage.removeItem(storageKey);
        if (mountedRef.current) Alert.alert("Загрузка остановлена", "Следующая загрузка начнётся заново.");
        return;
      }
      if (!state.resumeData) throw new Error("Resume data unavailable");
      await AsyncStorage.setItem(storageKey, android
        ? JSON.stringify({ offset: state.resumeData, revision }) : state.resumeData);
      if (mountedRef.current) Alert.alert("Загрузка приостановлена", "Нажмите скачивание для продолжения.");
    } catch (error) {
      pauseRequested.current = false;
      console.error("Pause failed:", error);
      if (mountedRef.current) Alert.alert("Не удалось сохранить паузу");
    } finally {
      finishPause();
      pausePending.current = null;
    }
  };

  const catalogSelection = { currentKey, busy, modelKey, projectorKey, modelFiles, projectorFiles };
  const latestCatalog = useRef(catalogSelection);
  latestCatalog.current = catalogSelection;

  const deleteModel = () => {
    const existing = modelFiles?.[currentKey];
    const existingProjector = projectorFiles?.[currentKey];
    if (!existing || busy || modelKey === currentKey || projectorKey === currentKey) return;

    Alert.alert("Удалить модель?", "Файлы этой версии будут удалены с устройства.", [
      { text: "Отмена", style: "cancel" },
      { text: "Удалить", style: "destructive", onPress: () => {
        const latest = latestCatalog.current;
        if (!mountedRef.current || latest.currentKey !== currentKey || latest.busy ||
          latest.modelKey === currentKey || latest.projectorKey === currentKey ||
          latest.modelFiles?.[currentKey] !== existing ||
          latest.projectorFiles?.[currentKey] !== existingProjector ||
          activeKeyRef.current || activeTransfers.has(modelFilePath) ||
          (projectorFilePath && activeTransfers.has(projectorFilePath))) return;
        const targetUris = [existing, existingProjector].filter(Boolean);
        if ([latest.modelFiles, latest.projectorFiles].some(files =>
          Object.entries(files ?? {}).some(([key, uri]) => key !== currentKey && targetUris.includes(uri)))) {
          Alert.alert("Удаление недоступно", "Этот файл используется другой моделью.");
          return;
        }
        activeKeyRef.current = currentKey;
        activeTransfers.add(modelFilePath);
        if (projectorFilePath) activeTransfers.add(projectorFilePath);

        void (async () => {
          try {
            if (useNative) await forgetCatalogNativeTransfers(nativeDownloads.cancel, currentKey, modelUrl, projectorUrl);
            const current = latestCatalog.current;
            if (!mountedRef.current || current.busy || current.modelKey === currentKey ||
              current.projectorKey === currentKey || current.modelFiles?.[currentKey] !== existing ||
              current.projectorFiles?.[currentKey] !== existingProjector) {
              if (mountedRef.current) Alert.alert("Состояние модели изменилось. Файлы не удалены.");
              return;
            }
            await FileSystem.deleteAsync(existing, { idempotent: true });
            setModelFiles?.(prev => {
              if (prev?.[currentKey] !== existing) return prev;
              const updated = { ...prev };
              delete updated[currentKey];
              return updated;
            });
            if (existingProjector) {
              await FileSystem.deleteAsync(existingProjector, { idempotent: true });
              setProjectorFiles?.(prev => {
                if (prev?.[currentKey] !== existingProjector) return prev;
                const updated = { ...prev };
                delete updated[currentKey];
                return updated;
              });
            }
          } catch (error) {
            console.error("Delete failed:", error);
            if (mountedRef.current) Alert.alert("Не удалось удалить модель");
          } finally {
            activeKeyRef.current = null;
            activeTransfers.delete(modelFilePath);
            if (projectorFilePath) activeTransfers.delete(projectorFilePath);
          }
        })();
      } },
    ]);
  };

  const selectModel = () => {
    if (activeKeyRef.current || activeTransfers.has(modelFilePath)) return;
    const existing = modelFiles?.[currentKey];
    if (!existing) {
      console.warn("Model file not found, cannot select");
      return;
    }
    setModelKey?.(currentKey);
    if (projectorFiles?.[currentKey]) {
      setProjectorKey?.(currentKey);
    } else {
      setProjectorKey?.(undefined);
    }
  };

  useEffect(() => {
    let alive = true;
    const loadTag = async () => {
      try {
        const storedTag = await AsyncStorage.getItem(`model-${id}-selected-tag`);
        if (alive && storedTag && tags[storedTag] && !activeKeyRef.current) setTag(storedTag);
      } catch (error) {
        console.error("Error loading selected tag:", error);
      }
    };
    void loadTag();
    return () => { alive = false; };
  }, [id, tags]);

  const chooseTag = (value: string) => {
    if (activeKeyRef.current) return;
    setTag(value);
    void AsyncStorage.setItem(`model-${id}-selected-tag`, value).catch(error => console.error("Error saving selected tag:", error));
  };

  const styles = StyleSheet.create({
    view: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      borderBottomColor: colorScheme.outlineVariant,
      borderBottomWidth: 1,
      padding: 16,
    },
    downloadedOptions: {
      flexDirection: "row",
      alignItems: "center",
      gap: 8,
    },
    button: {
      backgroundColor: colorScheme.primaryContainer,
      borderRadius: 16,
      padding: 4,
    },
    deleteButton: {
      backgroundColor: colorScheme.errorContainer,
      borderRadius: 16,
      padding: 4,
    },
    titleView: {
      flexDirection: "row",
      alignItems: "center",
      gap: 8,
    },
    name: {
      color: colorScheme.secondary,
    },
    textButton: {
      color: modelKey === currentKey ? colorScheme.onPrimary : colorScheme.onPrimaryContainer,
      backgroundColor: modelKey === currentKey ? colorScheme.primary : colorScheme.primaryContainer,
      paddingVertical: 4,
      paddingHorizontal: 12,
      borderRadius: 20,
    },
  });

  const percent =
    progress?.totalBytesExpectedToWrite
      ? Math.min(99, Math.floor((progress.totalBytesWritten / progress.totalBytesExpectedToWrite) * 100))
      : undefined;

  const projectorPercent =
    projectorProgress?.totalBytesExpectedToWrite
      ? Math.min(99, Math.floor((projectorProgress.totalBytesWritten / projectorProgress.totalBytesExpectedToWrite) * 100))
      : undefined;

  return (
    <View style={styles.view}>
      <View style={styles.titleView}>
        <Text style={styles.name}>{name}</Text>
        <Dropdown
          items={Object.keys(tags).map((key) => ({ label: key, value: key }))}
          selectedValue={tag}
          onValueChange={chooseTag}
        />
      </View>

      {isDownloading && (
        <Text style={styles.name}>
          {nativeStatus || (projectorFileName ? `Model: ${percent}%  Proj: ${projectorPercent ?? 0}%` : percent === undefined ? "Starting..." : `${percent}%`)}
        </Text>
      )}

      {isDownloading && !useNative && progress && <TouchableOpacity onPress={pauseDownload}><Text style={styles.textButton}>{restartOnStop ? "Остановить без сохранения" : "Пауза"}</Text></TouchableOpacity>}

      {!isDownloading && !downloaded && (
        <MaterialIconButton
          icon="download"
          size={18}
          style={styles.button}
          color={colorScheme.onPrimaryContainer}
          onPress={() => void downloadModel()}
        />
      )}

      {downloaded && (
        <View style={styles.downloadedOptions}>
          <MaterialIconButton
            icon="delete"
            size={18}
            style={styles.deleteButton}
            color={colorScheme.onErrorContainer}
            disabled={busy || modelKey === currentKey || projectorKey === currentKey}
            onPress={deleteModel}
          />
          <TouchableOpacity onPress={selectModel}>
            <Text style={styles.textButton}>Select</Text>
          </TouchableOpacity>
        </View>
      )}
    </View>
  );
}

function Download() {
  const { colorScheme } = useSystem();
  const { modelFiles, modelKey, busy, ready, setModelKey, setModelFiles, projectorFiles, setProjectorKey, pickModelFile } = useLLM();
  const [tab, setTab] = useState<"library" | "catalog">("library");
  const [search, setSearch] = useState("");
  const deletingRef = useRef(false);
  const [deleting, setDeleting] = useState(false);
  const currentLibrary = useRef({ busy, modelKey, modelFiles, projectorFiles, setModelFiles });
  currentLibrary.current = { busy, modelKey, modelFiles, projectorFiles, setModelFiles };
  const deleteImportedModel = (key: string) => {
    const shownUri = modelFiles?.[key];
    if (!shownUri || !key.endsWith(" (local)") || busy || key === modelKey || deletingRef.current || !setModelFiles) return;
    Alert.alert("Удалить локальную модель?", "Файл будет удалён с устройства. Это действие нельзя отменить.", [
      { text: "Отмена", style: "cancel" },
      { text: "Удалить", style: "destructive", onPress: () => {
        if (deletingRef.current) return;
        const latest = currentLibrary.current;
        if (latest.setModelFiles !== setModelFiles) return;
        const decision = importedModelDeletion(key, shownUri, FileSystem.documentDirectory, latest);
        if ("refusal" in decision) {
          const message = decision.refusal === "shared" ? "Этот файл используется другой записью библиотеки."
            : decision.refusal === "changed" ? "Состояние модели изменилось. Файл не удалён."
            : "Для этой модели безопасное удаление пока не поддерживается.";
          Alert.alert("Удаление недоступно", message);
          return;
        }
        const { uri } = decision;
        deletingRef.current = true;
        setDeleting(true);
        void (async () => {
          try {
            await FileSystem.deleteAsync(uri);
            setModelFiles(prev => {
              if (prev[key] !== uri) return prev;
              const next = { ...prev };
              delete next[key];
              return next;
            });
          } catch (error) {
            console.error("Unable to delete imported model:", error);
            Alert.alert("Не удалось удалить модель");
          } finally {
            deletingRef.current = false;
            setDeleting(false);
          }
        })();
      } },
    ]);
  };
  const [fileSizes, setFileSizes] = useState<Record<string, number>>({});
  const filesSignature = JSON.stringify(modelFiles ?? {});
  useEffect(() => {
    let cancelled = false;
    const inspect = async () => {
      const sizes: Record<string, number> = {};
      await Promise.all(Object.entries(modelFiles ?? {}).map(async ([key, uri]) => {
        try {
          const info = await FileSystem.getInfoAsync(uri);
          if (info.exists && !info.isDirectory && typeof info.size === "number") sizes[key] = info.size;
        } catch (error) { console.warn("Unable to inspect model file:", key, error); }
      }));
      if (!cancelled) setFileSizes(sizes);
    };
    void inspect();
    return () => { cancelled = true; };
  // Reinspect when registered model paths change.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filesSignature]);
  const visibleKeys = Object.keys(modelFiles ?? {}).filter(key => key.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase())).sort();
  const insets = useSafeAreaInsets();

  const styles = StyleSheet.create({
    view: {
      flex: 1,
      flexDirection: "column",
      backgroundColor: colorScheme.surface,
      paddingHorizontal: 16,
      paddingVertical: 8,
      gap: 8
    },
    content: {
      // Edge-to-edge: keep the last model card clear of the navigation bar.
      paddingBottom: insets.bottom + 8,
    }
  });

  return (
    <ScrollView
      testID="download-page"
      style={styles.view}
      contentContainerStyle={styles.content}
    >
      <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap", marginBottom: 12 }}>
        {(["library", "catalog"] as const).map(item => (
          <TouchableOpacity key={item} accessibilityRole="button" accessibilityState={{ selected: tab === item }} onPress={() => setTab(item)}
            style={{ padding: 12, borderRadius: 16, backgroundColor: tab === item ? colorScheme.primary : colorScheme.primaryContainer }}>
            <Text style={{ color: tab === item ? colorScheme.onPrimary : colorScheme.onPrimaryContainer }}>{item === "library" ? "Скачанные модели" : "Скачать модели"}</Text>
          </TouchableOpacity>
        ))}
        <TouchableOpacity accessibilityRole="button" disabled={busy || deleting || !pickModelFile} onPress={() => { if (!deletingRef.current) void pickModelFile?.().catch(() => Alert.alert("Не удалось импортировать модель")); }}
          style={{ padding: 12, borderRadius: 16, backgroundColor: colorScheme.primaryContainer, opacity: busy || !pickModelFile ? 0.5 : 1 }}>
          <Text style={{ color: colorScheme.onPrimaryContainer }}>Импорт GGUF</Text>
        </TouchableOpacity>
      </View>
      {tab === "library" && (
        <View style={{ gap: 12 }}>
          <TextInput accessibilityLabel="Поиск скачанных моделей" placeholder="Поиск по моделям..." placeholderTextColor={colorScheme.secondary} value={search} onChangeText={setSearch}
            style={{ color: colorScheme.onSurface, borderColor: colorScheme.outlineVariant, borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10 }} />
          {visibleKeys.length === 0 && Object.keys(modelFiles ?? {}).length > 0 && <Text style={{ color: colorScheme.onSurface }}>Ничего не найдено.</Text>}
          {Object.keys(modelFiles ?? {}).length === 0 && <Text style={{ color: colorScheme.onSurface }}>Нет скачанных моделей. Откройте каталог или импортируйте GGUF.</Text>}
          {visibleKeys.map(key => ( 
            <View key={key} style={{ padding: 12, gap: 8, borderBottomWidth: 1, borderBottomColor: colorScheme.outlineVariant }}>
              <Text style={{ color: colorScheme.onSurface }}>{key}</Text>
              <Text style={{ color: colorScheme.secondary }}>
                GGUF{fileSizes[key] !== undefined ? " • " + (fileSizes[key] / (1024 ** 3)).toFixed(2) + " ГБ" : " • размер неизвестен"}
                {key.endsWith("(local)") ? " • импортирована" : " • скачана"}
              </Text>
              <TouchableOpacity accessibilityRole="button" disabled={busy || deleting || !setModelKey || (modelKey === key && ready)}
                onPress={() => { if (!deletingRef.current) { setProjectorKey?.(projectorFiles?.[key] ? key : undefined); setModelKey?.(key); } }}
                style={{ padding: 12, borderRadius: 12, backgroundColor: colorScheme.primaryContainer, opacity: busy ? 0.5 : 1 }}>
                <Text style={{ color: colorScheme.onPrimaryContainer }}>{modelKey === key ? (busy ? "Загрузка / ожидание" : ready ? "Активна" : "Загрузить в память") : "Выбрать модель"}</Text>
              </TouchableOpacity>
              {modelKey === key && <TouchableOpacity accessibilityRole="button" disabled={busy || !setModelKey}
                onPress={() => { setModelKey?.(undefined); setProjectorKey?.(undefined); }}
                style={{ padding: 10, borderRadius: 12, backgroundColor: colorScheme.primaryContainer, opacity: busy ? 0.5 : 1 }}>
                <Text style={{ color: colorScheme.onPrimaryContainer }}>Выгрузить модель из памяти (файл останется)</Text>
              </TouchableOpacity>}
              {key.endsWith("(local)") && <TouchableOpacity accessibilityRole="button"
                disabled={busy || deleting || modelKey === key || !setModelFiles}
                onPress={() => deleteImportedModel(key)}
                style={{ padding: 10, borderRadius: 12, backgroundColor: colorScheme.errorContainer, opacity: busy || modelKey === key ? 0.5 : 1 }}>
                <Text style={{ color: colorScheme.onErrorContainer }}>{modelKey === key ? "Сначала выгрузите или переключите модель" : "Удалить локальную модель"}</Text>
              </TouchableOpacity>}
            </View>
          ))}
        </View>
      )}
      <View style={{ display: tab === "catalog" ? "flex" : "none" }}>
      {HuggingfaceModels.map((model, index) => (
        <ModelDownload 
          key={index}
          source={model}
        />
      ))}
      </View>
    </ScrollView>
  );
}

export default Download;
