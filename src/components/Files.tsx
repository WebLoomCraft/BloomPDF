import { useEffect, useState } from "react";
import { Cloud, Download, HardDrive, History as HistoryIcon, X } from "lucide-react";
import { useSession, type Mode } from "../state/session";
import { Notice, Progress } from "./primitives";
import { formatBytes } from "../lib/format";
import { cn } from "../utils/cn";
import { TOOL_BY_ID, type ToolId } from "../tools/registry";

export const isNavTarget = (v: unknown): v is NavTarget =>
  v === "home" || v === "history" || (typeof v === "string" && v in TOOL_BY_ID);

export type NavTarget = "home" | "history" | ToolId;

/** Switch the top-level view from anywhere (App listens for this event). */
export const NAV_EVENT = "bloompdf:nav";

export function navigate(to: NavTarget) {
  window.dispatchEvent(new CustomEvent<NavTarget>(NAV_EVENT, { detail: to }));
}

function useNow(ms = 1000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), ms);
    return () => window.clearInterval(t);
  }, [ms]);
  return now;
}

/** Seconds until the server deletes the workspace (null when unknown) and the quota used, in %. */
export function useServerQuota() {
  const { server } = useSession();
  const now = useNow();
  const remaining = server.expiresAtLocal ? Math.max(0, Math.round((server.expiresAtLocal - now) / 1000)) : null;
  const pct = Math.min(100, (server.usedBytes / Math.max(1, server.maxBytes)) * 100);
  return { remaining, pct };
}

export function formatClock(totalSeconds: number) {
  const s = Math.max(0, Math.round(totalSeconds));
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

/** Choose where documents live while you edit them. */
export function ModeSwitch({ compact }: { compact?: boolean }) {
  const { mode, setMode, server, files } = useSession();
  const locked = files.length > 0;
  const ready = server.available === true;
  const maxLabel = formatBytes(server.maxBytes, 0);
  const idleMin = Math.round(server.idleMs / 60000);

  const options: { id: Mode; icon: typeof Cloud; title: string; sub: string; disabled: boolean; hint?: string }[] = [
    {
      id: "local",
      icon: HardDrive,
      title: "Browser RAM only",
      sub: "0 bytes uploaded · gone when the tab closes",
      disabled: false,
    },
    {
      id: "server",
      icon: Cloud,
      title: "Temporary server workspace",
      sub: `Up to ${maxLabel} · encrypted · auto-deleted after ${idleMin} min idle`,
      disabled: !ready,
      hint: ready ? undefined : "Not available on this host — start the Node server (see README)",
    },
  ];

  return (
    <div className="space-y-1.5">
      <div className="grid gap-2 sm:grid-cols-2">
        {options.map((o) => {
          const Icon = o.icon;
          const active = mode === o.id;
          const disabled = o.disabled || (locked && !active);
          return (
            <button
              key={o.id}
              type="button"
              disabled={disabled}
              title={o.hint ?? (locked && !active ? "Clear the session to switch mode" : undefined)}
              onClick={() => setMode(o.id)}
              className={cn(
                "flex items-start gap-2.5 rounded-xl border px-3 text-left transition disabled:cursor-not-allowed disabled:opacity-50",
                compact ? "py-2" : "py-2.5",
                active
                  ? "border-teal-500 bg-teal-50/70 ring-2 ring-teal-500/20"
                  : "border-slate-200 bg-white hover:border-abyss-300",
              )}
            >
              <span
                className={cn(
                  "mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg",
                  active ? "bg-abyss-800 text-teal-100" : "bg-slate-100 text-slate-500",
                )}
              >
                <Icon className="h-4 w-4" />
              </span>
              <span className="min-w-0">
                <span className="block text-[13px] font-bold text-abyss-900">{o.title}</span>
                <span className="block text-[11px] leading-snug text-slate-500">{o.sub}</span>
              </span>
            </button>
          );
        })}
      </div>
      {!compact && server.available === false ? (
        <p className="text-[11px] text-slate-400">
          This host serves the static app only, so documents stay in browser RAM. Run{" "}
          <code className="font-mono">node server/index.mjs</code> (or the Docker image) to enable the temporary server
          workspace.
        </p>
      ) : null}
      {!compact && locked ? (
        <p className="text-[11px] text-slate-400">Storage mode is locked while documents are loaded — wipe the session to change it.</p>
      ) : null}
    </div>
  );
}

/** Loaded documents with one-click downloads of the original and the edited version. */
export function FileList() {
  const { files, mode, server, progress, downloadCurrent, downloadVersion, removeFile } = useSession();
  const { remaining, pct } = useServerQuota();
  const [err, setErr] = useState<string | null>(null);

  const run = async (fn: () => Promise<void>) => {
    setErr(null);
    try {
      await fn();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Download failed");
    }
  };

  if (!files.length && !progress) return null;

  return (
    <div className="space-y-2">
      {progress ? (
        <div className="card p-3">
          <Progress pct={progress.pct} message={progress.message} />
        </div>
      ) : null}

      {mode === "server" && files.length ? (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 rounded-xl border border-sky-200 bg-sky-50/70 px-3 py-2 text-[11px] text-sky-900">
          <span className="flex items-center gap-1.5 font-bold">
            <Cloud className="h-3.5 w-3.5" /> Temporary workspace
          </span>
          <span className="flex min-w-[180px] flex-1 items-center gap-2">
            <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-sky-200">
              <span className="block h-full rounded-full bg-sky-600" style={{ width: `${Math.max(1.5, pct)}%` }} />
            </span>
            <span className="shrink-0 font-semibold tabular-nums">
              {formatBytes(server.usedBytes)} / {formatBytes(server.maxBytes, 0)}
            </span>
          </span>
          {remaining !== null ? (
            <span className={cn("font-semibold tabular-nums", remaining < 300 && "text-rose-700")}>
              Auto-delete in {formatClock(remaining)} if idle
            </span>
          ) : null}
        </div>
      ) : null}

      {err ? (
        <Notice tone="error" onClose={() => setErr(null)}>
          {err}
        </Notice>
      ) : null}

      <ul className="space-y-1.5">
        {files.map((f) => {
          const edited = f.currentN > 1;
          return (
            <li
              key={f.id}
              className="flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2"
            >
              <span className="rounded bg-abyss-800 px-1.5 py-0.5 text-[10px] font-bold text-teal-100 uppercase">{f.kind}</span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13px] font-semibold text-slate-800">{f.name}</span>
                <span className="block text-[11px] text-slate-400">
                  {f.kind === "pdf" ? `${f.pageCount} pages · ` : ""}
                  {formatBytes(f.size)} · {f.versions.length} version{f.versions.length === 1 ? "" : "s"}
                  {f.serverId ? " · server copy" : " · RAM only"}
                </span>
              </span>
              <span
                className={cn(
                  "rounded-full px-2 py-0.5 text-[10px] font-bold tabular-nums",
                  edited ? "bg-teal-100 text-teal-800" : "bg-slate-100 text-slate-500",
                )}
              >
                v{f.currentN}
                {edited ? " · edited" : " · original"}
              </span>
              <span className="flex shrink-0 items-center gap-1">
                <button
                  className="btn-primary px-2.5 py-1.5 text-[11px]"
                  onClick={() => void run(() => downloadCurrent(f.id))}
                  title="Download the current version"
                >
                  <Download className="h-3.5 w-3.5" /> {edited ? "Download edited" : "Download"}
                </button>
                {edited ? (
                  <button
                    className="btn-ghost px-2.5 py-1.5 text-[11px]"
                    onClick={() => void run(() => downloadVersion(f.id, 1))}
                    title="Download the file exactly as you uploaded it"
                  >
                    Original
                  </button>
                ) : null}
                <button className="btn-ghost px-2.5 py-1.5 text-[11px]" onClick={() => navigate("history")} title="Version history">
                  <HistoryIcon className="h-3.5 w-3.5" /> History
                </button>
                <button
                  className="rounded-lg p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                  onClick={() => removeFile(f.id)}
                  aria-label={`Remove ${f.name}`}
                  title="Remove this document and all of its versions"
                >
                  <X className="h-4 w-4" />
                </button>
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
