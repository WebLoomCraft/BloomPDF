import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { countPages } from "../lib/pdfTools";
import { liveHandles, wipeHandles } from "../lib/blobRegistry";
import { releaseAllDocs, releaseDocsByPrefix } from "../lib/pdfjs";
import * as api from "../lib/serverApi";
import { registerPublisher, type PublishOptions } from "../lib/publisher";
import { deliverAs, deliverFromUrl } from "../lib/deliver";
import { formatBytes, safeName } from "../lib/format";

export type FileKind = "pdf" | "image" | "docx" | "csv" | "text" | "other";
export type Mode = "local" | "server";
export type IdleChoice = 5 | 10 | 15 | 30;

export interface Version {
  n: number;
  label: string;
  tool: string;
  at: number;
  size: number;
  pageCount: number;
  /** true when this version became (or was) the working copy */
  applied: boolean;
  /** true when an encrypted copy exists in the temporary server workspace */
  remote: boolean;
  /** RAM copy. null when the bytes live only on the server (or are the current file.bytes). */
  bytes: Uint8Array | null;
}

export interface SessionFile {
  id: string;
  serverId?: string;
  name: string;
  kind: FileKind;
  mime: string;
  /** Bytes of the current version. */
  bytes: Uint8Array;
  size: number;
  pageCount: number;
  addedAt: number;
  /** Bumped whenever the working bytes change, so caches invalidate. */
  rev: number;
  versions: Version[];
  currentN: number;
  nextN: number;
  derived?: boolean;
}

export interface DocEvent {
  id: number;
  at: number;
  fileId: string;
  fileName: string;
  tool: string;
  label: string;
  versionN?: number;
  size?: number;
}

export interface LogEntry {
  id: number;
  at: number;
  message: string;
  level: "info" | "warn" | "ok";
}

export interface ServerStatus {
  /** null while probing */
  available: boolean | null;
  maxBytes: number;
  idleMs: number;
  usedBytes: number;
  expiresAtLocal: number | null;
}

interface SessionValue {
  files: SessionFile[];
  addFiles: (list: File[]) => Promise<{ added: number; rejected: { name: string; reason: string }[] }>;
  removeFile: (id: string) => void;
  log: (message: string, level?: LogEntry["level"]) => void;
  entries: LogEntry[];
  events: DocEvent[];
  wipe: (reason?: string, opts?: { skipServer?: boolean }) => void;
  dirty: boolean;
  progress: { pct: number; message: string } | null;
  setProgress: (v: { pct: number; message: string } | null) => void;
  idleMinutes: number;
  setIdleMinutes: (v: IdleChoice) => void;
  idleLocked: boolean;
  idleRemaining: number;
  purgedBy: string | null;
  memHandles: { urls: number; blobs: number; buffers: number; bytes: number };
  residentBytes: number;
  mode: Mode;
  setMode: (m: Mode) => void;
  server: ServerStatus;
  downloadVersion: (fileId: string, n: number) => Promise<void>;
  downloadCurrent: (fileId: string) => Promise<void>;
  restoreVersion: (fileId: string, n: number) => Promise<void>;
  deleteVersion: (fileId: string, n: number) => Promise<void>;
  getVersionBytes: (fileId: string, n: number) => Promise<Uint8Array>;
  touchServer: () => Promise<void>;
}

const SessionContext = createContext<SessionValue | null>(null);

export function useSession(): SessionValue {
  const ctx = useContext(SessionContext);
  if (!ctx) throw new Error("useSession must be used inside <SessionProvider>");
  return ctx;
}

function kindOf(file: File): FileKind {
  const name = file.name.toLowerCase();
  if (file.type === "application/pdf" || name.endsWith(".pdf")) return "pdf";
  if (file.type.startsWith("image/")) return "image";
  // Legacy binary .doc and .rtf cannot be parsed in the browser; they are rejected up front.
  if (name.endsWith(".docx")) return "docx";
  if (name.endsWith(".csv") || name.endsWith(".tsv")) return "csv";
  if (name.endsWith(".rtf") || name.endsWith(".doc")) return "other";
  if (file.type.startsWith("text/") || name.endsWith(".txt")) return "text";
  return "other";
}

let logCounter = 0;
let eventCounter = 0;
const newId = () => `f${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

/** File name used for a download of one version. v1 keeps the name the user uploaded. */
export function versionFileName(file: SessionFile, v: Version): string {
  if (v.n === 1) return file.name;
  const slug = v.tool.replace(/[^a-z0-9]+/gi, "-").toLowerCase();
  return `${safeName(file.name)}_v${v.n}_${slug}.pdf`;
}

const DEFAULT_SERVER: ServerStatus = {
  available: null,
  maxBytes: 500 * 1024 * 1024,
  idleMs: 30 * 60 * 1000,
  usedBytes: 0,
  expiresAtLocal: null,
};

export function SessionProvider({ children }: { children: ReactNode }) {
  const [files, setFiles] = useState<SessionFile[]>([]);
  const [entries, setEntries] = useState<LogEntry[]>([]);
  const [events, setEvents] = useState<DocEvent[]>([]);
  const [progress, setProgress] = useState<{ pct: number; message: string } | null>(null);
  const [idleMinutes, setIdleMinutesState] = useState<number>(15);
  const [idleRemaining, setIdleRemaining] = useState<number>(15 * 60);
  const [purgedBy, setPurgedBy] = useState<string | null>(null);
  const [memHandles, setMemHandles] = useState(liveHandles());
  const [mode, setModeState] = useState<Mode>("local");
  const [server, setServerState] = useState<ServerStatus>(DEFAULT_SERVER);

  const lastActivity = useRef<number>(Date.now());
  const lastTouch = useRef<number>(0);
  const filesRef = useRef<SessionFile[]>([]);
  const modeRef = useRef<Mode>("local");
  const serverRef = useRef<ServerStatus>(DEFAULT_SERVER);
  const modeChosen = useRef(false);

  const mutate = useCallback((fn: (prev: SessionFile[]) => SessionFile[]) => {
    const next = fn(filesRef.current);
    filesRef.current = next;
    setFiles(next);
  }, []);

  const updateServer = useCallback((patch: Partial<ServerStatus>) => {
    serverRef.current = { ...serverRef.current, ...patch };
    setServerState(serverRef.current);
  }, []);

  const syncMeta = useCallback(
    (m: api.ServerMeta) =>
      updateServer({
        usedBytes: m.usedBytes,
        maxBytes: m.maxBytes,
        idleMs: m.idleMs,
        expiresAtLocal: Date.now() + (m.expiresAt - m.serverTime),
      }),
    [updateServer],
  );

  const log = useCallback((message: string, level: LogEntry["level"] = "info") => {
    setEntries((prev) => [{ id: ++logCounter, at: Date.now(), message, level }, ...prev].slice(0, 150));
  }, []);

  const pushEvent = useCallback((e: Omit<DocEvent, "id" | "at">) => {
    setEvents((prev) => [{ ...e, id: ++eventCounter, at: Date.now() }, ...prev].slice(0, 600));
  }, []);

  const residentBytes = useMemo(() => {
    let n = 0;
    for (const f of files) {
      n += f.bytes.byteLength;
      for (const v of f.versions) if (v.bytes && v.bytes !== f.bytes) n += v.bytes.byteLength;
    }
    return n;
  }, [files]);

  useEffect(() => {
    setMemHandles(liveHandles());
  }, [files]);

  // ─── mode ───────────────────────────────────────────────────────────────────
  const applyMode = useCallback(
    (next: Mode) => {
      modeRef.current = next;
      setModeState(next);
      setIdleMinutesState(next === "server" ? Math.max(1, Math.round(serverRef.current.idleMs / 60000)) : 15);
    },
    [],
  );

  const setMode = useCallback(
    (next: Mode) => {
      if (filesRef.current.length) {
        log("Wipe the session before switching storage mode.", "warn");
        return;
      }
      if (next === "server" && serverRef.current.available !== true) {
        log("The temporary server workspace is not available on this host.", "warn");
        return;
      }
      modeChosen.current = true;
      applyMode(next);
    },
    [applyMode, log],
  );

  useEffect(() => {
    let alive = true;
    void api.health().then((h) => {
      if (!alive) return;
      if (!h) return updateServer({ available: false });
      updateServer({ available: true, maxBytes: h.maxBytes, idleMs: h.idleMs });
      if (!modeChosen.current) applyMode("server");
    });
    return () => {
      alive = false;
    };
  }, [applyMode, updateServer]);

  // ─── wipe ───────────────────────────────────────────────────────────────────
  const wipe = useCallback(
    (reason = "Manual wipe", opts?: { skipServer?: boolean }) => {
      releaseAllDocs();
      const released = wipeHandles();
      if (api.hasSession()) {
        if (opts?.skipServer) api.clearSession();
        else void api.endSession();
      }
      filesRef.current = [];
      setFiles([]);
      setEvents([]);
      setProgress(null);
      updateServer({ usedBytes: 0, expiresAtLocal: null });
      setPurgedBy(`${reason} · ${released} blob/URL handles revoked`);
      log(`Session purged — ${reason}. Buffers released${modeRef.current === "server" ? " and the server workspace deleted" : ""}.`, "ok");
      lastActivity.current = Date.now();
      setIdleRemaining(idleMinutes * 60);
    },
    [idleMinutes, log, updateServer],
  );

  // ─── upload ─────────────────────────────────────────────────────────────────
  const addFiles = useCallback(
    async (list: File[]) => {
      const rejected: { name: string; reason: string }[] = [];
      const added: SessionFile[] = [];

      let serverOk = modeRef.current === "server" && serverRef.current.available === true;
      if (serverOk) {
        try {
          syncMeta(await api.ensureSession());
        } catch (err) {
          serverOk = false;
          log(`Could not open a server workspace (${err instanceof Error ? err.message : "error"}). Using browser RAM only.`, "warn");
        }
      }

      for (const file of list) {
        const kind = kindOf(file);
        if (kind === "other") {
          const lower = file.name.toLowerCase();
          rejected.push({
            name: file.name,
            reason:
              lower.endsWith(".doc") || lower.endsWith(".rtf")
                ? "Legacy Word / RTF files are not supported — save as .docx or PDF first."
                : "Unsupported type",
          });
          continue;
        }
        try {
          const buffer = new Uint8Array(await file.arrayBuffer());
          if (!buffer.byteLength) throw new Error("The file is empty.");
          let pageCount = 1;
          if (kind === "pdf") {
            pageCount = await countPages(buffer);
            if (!pageCount) throw new Error("The PDF contains no pages.");
          }
          const mime = kind === "pdf" ? "application/pdf" : file.type || "application/octet-stream";

          let serverId: string | undefined;
          if (serverOk) {
            const { maxBytes, usedBytes } = serverRef.current;
            const free = Math.max(0, maxBytes - usedBytes);
            if (buffer.byteLength > free) {
              rejected.push({
                name: file.name,
                reason: `Would exceed the ${formatBytes(maxBytes)} temporary workspace (${formatBytes(free)} free). Delete old versions or wipe the session.`,
              });
              continue;
            }
            try {
              const res = await api.uploadFile(buffer, file.name, mime, (pct) =>
                setProgress({ pct, message: `Uploading ${file.name} to the temporary workspace…` }),
              );
              serverId = res.file.id;
              syncMeta(res);
            } catch (err) {
              if (err instanceof api.ApiError && err.status === 413) {
                rejected.push({ name: file.name, reason: err.message });
                continue;
              }
              log(`Server upload of ${file.name} failed (${err instanceof Error ? err.message : "error"}) — kept in browser RAM only.`, "warn");
            } finally {
              setProgress(null);
            }
          }

          const at = Date.now();
          added.push({
            id: newId(),
            serverId,
            name: file.name,
            kind,
            mime,
            bytes: buffer,
            size: buffer.byteLength,
            pageCount,
            addedAt: at,
            rev: 0,
            currentN: 1,
            nextN: 2,
            versions: [
              {
                n: 1,
                label: "Original upload",
                tool: "upload",
                at,
                size: buffer.byteLength,
                pageCount,
                applied: true,
                remote: Boolean(serverId),
                bytes: serverId ? null : buffer,
              },
            ],
          });
        } catch (err) {
          rejected.push({
            name: file.name,
            reason: err instanceof Error ? err.message : "Could not be parsed in-browser",
          });
        }
      }

      if (added.length) {
        mutate((prev) => [...prev, ...added]);
        for (const f of added) {
          pushEvent({ fileId: f.id, fileName: f.name, tool: "upload", label: "Original uploaded", versionN: 1, size: f.size });
        }
        const pages = added.reduce((n, f) => n + (f.kind === "pdf" ? f.pageCount : 1), 0);
        log(
          `Loaded ${added.length} document${added.length > 1 ? "s" : ""} (${pages} page${pages > 1 ? "s" : ""}). ${
            added.some((f) => f.serverId)
              ? "Encrypted copy held in the temporary workspace (auto-delete after inactivity)."
              : "No bytes left this device."
          }`,
          "ok",
        );
      }
      for (const r of rejected) log(`Skipped ${r.name}: ${r.reason}`, "warn");
      setPurgedBy(null);
      lastActivity.current = Date.now();
      return { added: added.length, rejected };
    },
    [log, mutate, pushEvent, syncMeta],
  );

  const removeFile = useCallback(
    (id: string) => {
      const target = filesRef.current.find((f) => f.id === id);
      if (!target) return;
      if (target.serverId) void api.deleteFile(target.serverId).then(syncMeta).catch(() => {});
      releaseDocsByPrefix(id);
      mutate((prev) => prev.filter((f) => f.id !== id));
      pushEvent({ fileId: id, fileName: target.name, tool: "remove", label: "Removed from the workspace (all versions deleted)" });
      log(`Dropped ${target.name} and released its buffers${target.serverId ? "; server copies deleted" : ""}.`, "info");
    },
    [log, mutate, pushEvent, syncMeta],
  );

  // ─── versions ───────────────────────────────────────────────────────────────
  const warnServer = useCallback(
    (err: unknown, what: string) => {
      if (err instanceof api.ApiError && err.status === 413) {
        log(`Temporary workspace is full (${formatBytes(serverRef.current.maxBytes)}): ${what} kept in browser RAM only. Delete old versions to free space.`, "warn");
      } else {
        log(`Server copy of ${what} failed (${err instanceof Error ? err.message : "error"}) — kept in browser RAM only.`, "warn");
      }
    },
    [log],
  );

  const commit = useCallback(
    async (o: PublishOptions): Promise<string | null> => {
      const kind = o.mode ?? (o.sourceId ? "replace" : "new");
      const bytes = o.bytes;
      const src = o.sourceId ? filesRef.current.find((f) => f.id === o.sourceId) : undefined;

      if (kind === "event" || !bytes) {
        pushEvent({ fileId: src?.id ?? "", fileName: src?.name ?? o.name ?? "Workspace", tool: o.tool, label: o.label });
        return src?.id ?? null;
      }

      const useServer = modeRef.current === "server" && api.hasSession();
      let pageCount = src?.pageCount ?? 1;
      try {
        pageCount = await countPages(bytes);
      } catch {
        /* encrypted or unparseable output — keep the previous count */
      }
      const at = Date.now();
      const download = o.download ?? true;
      const onUp = (pct: number) => setProgress({ pct, message: `Saving version to the temporary workspace… ${Math.round(pct)}%` });

      // ── a brand-new document
      if (kind === "new" || !src) {
        const id = newId();
        const name = `${safeName(o.name ?? "document")}.pdf`;
        let serverId: string | undefined;
        if (useServer) {
          try {
            const res = await api.uploadFile(bytes, name, "application/pdf", onUp);
            serverId = res.file.id;
            syncMeta(res);
          } catch (err) {
            warnServer(err, name);
          } finally {
            setProgress(null);
          }
        }
        const file: SessionFile = {
          id,
          serverId,
          name,
          kind: "pdf",
          mime: "application/pdf",
          bytes,
          size: bytes.byteLength,
          pageCount,
          addedAt: at,
          rev: 0,
          currentN: 1,
          nextN: 2,
          derived: o.derived,
          versions: [
            {
              n: 1,
              label: o.label,
              tool: o.tool,
              at,
              size: bytes.byteLength,
              pageCount,
              applied: true,
              remote: Boolean(serverId),
              bytes: serverId ? null : bytes,
            },
          ],
        };
        mutate((prev) => [...prev, file]);
        pushEvent({ fileId: id, fileName: name, tool: o.tool, label: o.label, versionN: 1, size: bytes.byteLength });
        if (download) deliverAs(name, bytes);
        log(`${o.label} → new document ${name} (${formatBytes(bytes.byteLength)}).`, "ok");
        return id;
      }

      // ── a new version of an existing document
      const n = src.nextN;
      const applied = kind === "replace";
      let remote = false;
      if (useServer && src.serverId) {
        try {
          const res = await api.uploadVersion(src.serverId, bytes, { n, label: o.label, tool: o.tool, applied }, onUp);
          remote = true;
          syncMeta(res);
        } catch (err) {
          warnServer(err, `version v${n}`);
        } finally {
          setProgress(null);
        }
      }
      const version: Version = {
        n,
        label: o.label,
        tool: o.tool,
        at,
        size: bytes.byteLength,
        pageCount,
        applied,
        remote,
        bytes: remote ? null : bytes,
      };
      mutate((prev) =>
        prev.map((f) => {
          if (f.id !== src.id) return f;
          // Older mirrored versions no longer need a RAM copy once the new one is safe on the server.
          const versions = applied
            ? f.versions.map((v) => (v.remote && v.bytes ? { ...v, bytes: null } : v))
            : f.versions;
          return applied
            ? {
                ...f,
                bytes,
                size: bytes.byteLength,
                pageCount,
                rev: f.rev + 1,
                versions: [...versions, version],
                currentN: n,
                nextN: n + 1,
              }
            : { ...f, versions: [...versions, version], nextN: n + 1 };
        }),
      );
      if (applied) releaseDocsByPrefix(src.id);
      pushEvent({ fileId: src.id, fileName: src.name, tool: o.tool, label: o.label, versionN: n, size: bytes.byteLength });
      if (download) deliverAs(versionFileName(src, version), bytes);
      log(`${o.label} → saved as v${n}${remote ? " (encrypted server copy stored)" : ""}.`, "ok");
      lastActivity.current = Date.now();
      return src.id;
    },
    [log, mutate, pushEvent, syncMeta, warnServer],
  );

  useEffect(() => {
    registerPublisher(commit);
    return () => registerPublisher(null);
  }, [commit]);

  const getVersionBytes = useCallback(async (fileId: string, n: number): Promise<Uint8Array> => {
    const f = filesRef.current.find((x) => x.id === fileId);
    const v = f?.versions.find((x) => x.n === n);
    if (!f || !v) throw new Error("Version not found.");
    if (n === f.currentN) return f.bytes;
    if (v.bytes) return v.bytes;
    if (v.remote && f.serverId) return api.fetchVersion(f.serverId, n);
    throw new Error("This version is no longer available.");
  }, []);

  const downloadVersion = useCallback(
    async (fileId: string, n: number) => {
      const f = filesRef.current.find((x) => x.id === fileId);
      const v = f?.versions.find((x) => x.n === n);
      if (!f || !v) throw new Error("Version not found.");
      const mime = n === 1 ? f.mime : "application/pdf";
      const name = versionFileName(f, v);
      const local = n === f.currentN ? f.bytes : v.bytes;
      if (local) deliverAs(name, local, mime);
      else if (v.remote && f.serverId) deliverFromUrl(await api.ticketUrl(f.serverId, n, name), name);
      else throw new Error("This version is no longer available.");
      pushEvent({ fileId, fileName: f.name, tool: "download", label: `Downloaded v${n}`, versionN: n, size: v.size });
      log(`Downloaded ${name}.`, "ok");
      lastActivity.current = Date.now();
      if (api.hasSession()) void api.touch().then(syncMeta).catch(() => {});
    },
    [log, pushEvent, syncMeta],
  );

  const downloadCurrent = useCallback(
    async (fileId: string) => {
      const f = filesRef.current.find((x) => x.id === fileId);
      if (!f) throw new Error("File not found.");
      await downloadVersion(fileId, f.currentN);
    },
    [downloadVersion],
  );

  const restoreVersion = useCallback(
    async (fileId: string, n: number) => {
      const f = filesRef.current.find((x) => x.id === fileId);
      const v = f?.versions.find((x) => x.n === n);
      if (!f || !v) throw new Error("Version not found.");
      if (!v.applied) throw new Error("Only versions of the working document can be restored.");
      const bytes = await getVersionBytes(fileId, n);
      await commit({
        tool: "restore",
        sourceId: fileId,
        bytes,
        label: `Restored v${n} as the working copy`,
        mode: "replace",
        download: false,
      });
    },
    [commit, getVersionBytes],
  );

  const deleteVersion = useCallback(
    async (fileId: string, n: number) => {
      const f = filesRef.current.find((x) => x.id === fileId);
      const v = f?.versions.find((x) => x.n === n);
      if (!f || !v) throw new Error("Version not found.");
      if (n === f.currentN) throw new Error("The current version cannot be deleted.");
      if (v.remote && f.serverId) syncMeta(await api.deleteVersion(f.serverId, n));
      mutate((prev) => prev.map((x) => (x.id === fileId ? { ...x, versions: x.versions.filter((y) => y.n !== n) } : x)));
      pushEvent({ fileId, fileName: f.name, tool: "delete", label: `Deleted v${n} (${v.label})`, versionN: n });
      log(`Deleted v${n} of ${f.name}; its bytes were released.`, "info");
    },
    [log, mutate, pushEvent, syncMeta],
  );

  const touchServer = useCallback(async () => {
    lastActivity.current = Date.now();
    if (!api.hasSession()) return;
    syncMeta(await api.touch());
  }, [syncMeta]);

  // ─── inactivity ─────────────────────────────────────────────────────────────
  useEffect(() => {
    const bump = () => {
      lastActivity.current = Date.now();
    };
    const evts: (keyof WindowEventMap)[] = ["pointerdown", "keydown", "wheel", "pointermove", "focus"];
    evts.forEach((e) => window.addEventListener(e, bump, { passive: true }));
    return () => evts.forEach((e) => window.removeEventListener(e, bump));
  }, []);

  useEffect(() => {
    setIdleRemaining(idleMinutes * 60);
  }, [idleMinutes]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      const now = Date.now();
      if (!filesRef.current.length) {
        setIdleRemaining(idleMinutes * 60);
        return;
      }
      const elapsed = (now - lastActivity.current) / 1000;
      const remaining = Math.max(0, Math.round(idleMinutes * 60 - elapsed));
      setIdleRemaining(remaining);

      // Keep the server-side timer in step with real user activity.
      if (modeRef.current === "server" && api.hasSession() && elapsed < 25 && now - lastTouch.current > 20_000) {
        lastTouch.current = now;
        void api.touch().then(syncMeta).catch(() => {});
      }
      if (remaining === 0) wipe(`Inactivity auto-purge after ${idleMinutes} minutes`);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [idleMinutes, wipe, syncMeta]);

  // Reconcile with the server: it is the authority on expiry.
  useEffect(() => {
    if (mode !== "server") return;
    const poll = window.setInterval(async () => {
      if (!api.hasSession()) return;
      try {
        const st = await api.getState();
        syncMeta(st);
        const alive = new Set(st.files.map((f) => f.id));
        const gone = filesRef.current.filter((f) => f.serverId && !alive.has(f.serverId));
        if (gone.length) {
          for (const f of gone) releaseDocsByPrefix(f.id);
          mutate((prev) => prev.filter((f) => !f.serverId || alive.has(f.serverId)));
          log(`${gone.length} document(s) were deleted by the server.`, "warn");
        }
      } catch (err) {
        if (err instanceof api.ApiError && err.status === 401) {
          wipe(`Server workspace deleted after ${Math.round(serverRef.current.idleMs / 60000)} minutes of inactivity`, {
            skipServer: true,
          });
        }
      }
    }, 15_000);
    return () => window.clearInterval(poll);
  }, [mode, syncMeta, mutate, log, wipe]);

  // ─── leaving the page ───────────────────────────────────────────────────────
  useEffect(() => {
    const before = (e: BeforeUnloadEvent) => {
      if (!filesRef.current.length) return;
      e.preventDefault();
      e.returnValue = "";
      return "";
    };
    const hide = (e: PageTransitionEvent) => {
      if (!e.persisted) api.endSessionOnExit();
    };
    window.addEventListener("beforeunload", before);
    window.addEventListener("pagehide", hide);
    return () => {
      window.removeEventListener("beforeunload", before);
      window.removeEventListener("pagehide", hide);
    };
  }, []);

  const value: SessionValue = {
    files,
    addFiles,
    removeFile,
    log,
    entries,
    events,
    wipe,
    dirty: files.length > 0,
    progress,
    setProgress,
    idleMinutes,
    // In server mode the server's expiry is authoritative; a shorter browser timer would only
    // pretend to protect data the server still holds, so the choice is locked there.
    setIdleMinutes: (v) => {
      if (mode !== "server") setIdleMinutesState(v);
    },
    idleLocked: mode === "server",
    idleRemaining,
    purgedBy,
    memHandles,
    residentBytes,
    mode,
    setMode,
    server,
    downloadVersion,
    downloadCurrent,
    restoreVersion,
    deleteVersion,
    getVersionBytes,
    touchServer,
  };

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}
