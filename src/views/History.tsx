import { useEffect, useState } from "react";
import { ArrowLeft, Cloud, Download, Eye, HardDrive, History as HistoryIcon, RotateCcw, Timer, Trash2 } from "lucide-react";
import { useSession, type DocEvent, type SessionFile, type Version } from "../state/session";
import { Badge, EmptyState, Modal, Notice, Spinner } from "../components/primitives";
import { PageCanvas } from "../components/PageCanvas";
import { Footer } from "../components/Shell";
import { formatClock, useNow } from "../components/Files";
import { releaseDoc } from "../lib/pdfjs";
import { CHANGELOG } from "../lib/changelog";
import { formatBytes, percentDelta } from "../lib/format";
import { cn } from "../utils/cn";

type Tone = "slate" | "teal" | "amber" | "rose" | "green" | "ink";

function toolTone(tool: string): Tone {
  if (tool === "redact" || tool === "delete" || tool === "remove") return "rose";
  if (tool === "upload") return "green";
  if (tool === "restore") return "amber";
  if (tool === "download") return "slate";
  return "teal";
}

const stamp = (t: number) =>
  new Date(t).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" });

// ─────────────────────────────────────────────────────────── page ────────────

export function HistoryPage({ onBack }: { onBack: () => void }) {
  const { files, events } = useSession();
  const [preview, setPreview] = useState<{ fileId: string; n: number } | null>(null);
  const previewFile = preview ? files.find((f) => f.id === preview.fileId) : undefined;
  const totalVersions = files.reduce((n, f) => n + f.versions.length, 0);

  return (
    <>
      <main className="mx-auto max-w-[1500px] px-4 py-5 lg:px-6">
        <button
          onClick={onBack}
          className="mb-3 inline-flex items-center gap-1.5 text-xs font-bold text-abyss-700 hover:text-abyss-900"
        >
          <ArrowLeft className="h-3.5 w-3.5" /> All tools
        </button>

        <header className="flex items-start gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-abyss-800 text-teal-100">
            <HistoryIcon className="h-5 w-5" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-xl font-extrabold text-abyss-900">Version history</h1>
              <Badge tone="teal">
                {files.length} document{files.length === 1 ? "" : "s"} · {totalVersions} version{totalVersions === 1 ? "" : "s"}
              </Badge>
            </div>
            <p className="mt-0.5 max-w-3xl text-[13px] leading-relaxed text-slate-500">
              Every change you make is saved as a new version: merges, splits, page edits, compression, stamps,
              annotations, redactions, flattening, scrubbing and encryption. Download any version, preview it, restore it
              as the working copy, or delete it to free space. Nothing is overwritten.
            </p>
          </div>
        </header>

        <div className="mt-5 grid gap-4 xl:grid-cols-[minmax(0,1fr)_390px]">
          <div className="min-w-0 space-y-4">
            {files.length ? (
              files.map((f) => <FileHistory key={f.id} file={f} onPreview={(n) => setPreview({ fileId: f.id, n })} />)
            ) : (
              <EmptyState icon={<HistoryIcon className="h-6 w-6" />} title="No documents yet">
                Upload a PDF from the Tools page. Each edit you make will appear here as a numbered version with its own
                download, preview and restore buttons.
              </EmptyState>
            )}
          </div>

          <aside className="min-w-0 space-y-4">
            <WorkspaceCard />
            <ActivityCard events={events} />
            <ChangelogCard />
          </aside>
        </div>
      </main>
      <Footer />
      {preview && previewFile ? <PreviewModal file={previewFile} n={preview.n} onClose={() => setPreview(null)} /> : null}
    </>
  );
}

// ─────────────────────────────────────────────────────────── per file ────────

function FileHistory({ file, onPreview }: { file: SessionFile; onPreview: (n: number) => void }) {
  const { downloadVersion, restoreVersion, deleteVersion } = useSession();
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const versions = [...file.versions].sort((a, b) => b.n - a.n);

  const run = async (key: string, fn: () => Promise<void>) => {
    setBusy(key);
    setErr(null);
    try {
      await fn();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Action failed");
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className="card p-4">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="min-w-0 flex-1 truncate text-[15px] font-bold text-abyss-900">{file.name}</h2>
        <Badge tone="teal">current v{file.currentN}</Badge>
        <Badge tone="slate">
          {file.kind === "pdf" ? `${file.pageCount} pages · ` : ""}
          {formatBytes(file.size)}
        </Badge>
        <button
          className="btn-primary px-3 py-1.5 text-xs"
          disabled={busy !== null}
          onClick={() => void run("cur", () => downloadVersion(file.id, file.currentN))}
        >
          {busy === "cur" ? <Spinner /> : <Download className="h-3.5 w-3.5" />} Download current
        </button>
      </div>

      {err ? (
        <div className="mt-3">
          <Notice tone="error" onClose={() => setErr(null)}>
            {err}
          </Notice>
        </div>
      ) : null}

      <ol className="relative mt-4 space-y-3 border-l-2 border-slate-200 pl-5">
        {versions.map((v, i) => (
          <VersionRow
            key={v.n}
            file={file}
            v={v}
            prev={versions[i + 1]}
            busy={busy}
            onPreview={() => onPreview(v.n)}
            onDownload={() => void run(`d${v.n}`, () => downloadVersion(file.id, v.n))}
            onRestore={() => void run(`r${v.n}`, () => restoreVersion(file.id, v.n))}
            onDelete={() => void run(`x${v.n}`, () => deleteVersion(file.id, v.n))}
          />
        ))}
      </ol>
    </section>
  );
}

function VersionRow({
  file,
  v,
  prev,
  busy,
  onPreview,
  onDownload,
  onRestore,
  onDelete,
}: {
  file: SessionFile;
  v: Version;
  prev?: Version;
  busy: string | null;
  onPreview: () => void;
  onDownload: () => void;
  onRestore: () => void;
  onDelete: () => void;
}) {
  const current = v.n === file.currentN;
  const canPreview = file.kind === "pdf" || v.n > 1;
  const delta = prev ? percentDelta(prev.size, v.size) : null;
  const btn = "btn-ghost px-2.5 py-1 text-[11px]";

  return (
    <li className="relative">
      <span
        className={cn(
          "absolute top-1.5 -left-[27px] h-3 w-3 rounded-full border-2 border-white",
          current ? "bg-teal-600 ring-2 ring-teal-300" : v.applied ? "bg-slate-400" : "bg-amber-400",
        )}
      />
      <div className={cn("rounded-xl border px-3 py-2.5", current ? "border-teal-300 bg-teal-50/50" : "border-slate-200 bg-white")}>
        <div className="flex flex-wrap items-center gap-2">
          <span className="rounded-md bg-abyss-800 px-1.5 py-0.5 text-[11px] font-bold tabular-nums text-teal-100">v{v.n}</span>
          <span className="min-w-0 flex-1 text-[13px] font-semibold text-slate-800">{v.label}</span>
          {current ? <Badge tone="teal">Current</Badge> : null}
          {!v.applied ? <Badge tone="amber">Export copy</Badge> : null}
        </div>

        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-500">
          <Badge tone={toolTone(v.tool)}>{v.tool}</Badge>
          <span>{stamp(v.at)}</span>
          <span className="tabular-nums">
            {formatBytes(v.size)}
            {delta ? <span className={cn("ml-1", delta.startsWith("-") ? "text-emerald-600" : "text-amber-600")}>({delta})</span> : null}
          </span>
          {file.kind === "pdf" || v.n > 1 ? <span>{v.pageCount} pp</span> : null}
          <span className="inline-flex items-center gap-1">
            {v.remote ? <Cloud className="h-3 w-3 text-sky-600" /> : <HardDrive className="h-3 w-3" />}
            {v.remote ? "encrypted server copy" : "browser RAM"}
          </span>
        </div>

        <div className="mt-2 flex flex-wrap gap-1.5">
          <button className="btn-primary px-2.5 py-1 text-[11px]" disabled={busy !== null} onClick={onDownload}>
            {busy === `d${v.n}` ? <Spinner /> : <Download className="h-3.5 w-3.5" />} Download
          </button>
          {canPreview ? (
            <button className={btn} onClick={onPreview} disabled={busy !== null}>
              <Eye className="h-3.5 w-3.5" /> Preview
            </button>
          ) : null}
          {v.applied && !current ? (
            <button className={btn} disabled={busy !== null} onClick={onRestore}>
              {busy === `r${v.n}` ? <Spinner /> : <RotateCcw className="h-3.5 w-3.5" />} Restore
            </button>
          ) : null}
          {!current ? (
            <button
              className="btn-ghost px-2.5 py-1 text-[11px] hover:text-rose-600"
              disabled={busy !== null}
              onClick={onDelete}
              title="Delete this version and free its space"
            >
              {busy === `x${v.n}` ? <Spinner /> : <Trash2 className="h-3.5 w-3.5" />} Delete
            </button>
          ) : null}
        </div>
      </div>
    </li>
  );
}

// ─────────────────────────────────────────────────────────── preview ─────────

function PreviewModal({ file, n, onClose }: { file: SessionFile; n: number; onClose: () => void }) {
  const { getVersionBytes } = useSession();
  const [bytes, setBytes] = useState<Uint8Array | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [page, setPage] = useState(0);
  const v = file.versions.find((x) => x.n === n);
  const docId = `preview-${file.id}-${n}`;
  const pages = v?.pageCount ?? 1;

  useEffect(() => {
    let alive = true;
    getVersionBytes(file.id, n)
      .then((b) => alive && setBytes(b))
      .catch((e) => alive && setErr(e instanceof Error ? e.message : "Could not load this version"));
    return () => {
      alive = false;
      releaseDoc(docId);
    };
  }, [file.id, n, docId, getVersionBytes]);

  return (
    <Modal open onClose={onClose} title={`${file.name} · v${n}`} width="max-w-3xl">
      {err ? (
        <Notice tone="error">{err}</Notice>
      ) : !bytes ? (
        <div className="flex items-center justify-center gap-2 py-16 text-sm text-slate-500">
          <Spinner /> Loading version…
        </div>
      ) : (
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="font-semibold text-slate-600">{v?.label}</span>
            <span className="flex items-center gap-2">
              <button className="btn-ghost px-2.5 py-1 text-xs" disabled={page === 0} onClick={() => setPage((p) => p - 1)}>
                Prev
              </button>
              <span className="font-bold tabular-nums text-slate-600">
                {page + 1} / {pages}
              </span>
              <button className="btn-ghost px-2.5 py-1 text-xs" disabled={page >= pages - 1} onClick={() => setPage((p) => p + 1)}>
                Next
              </button>
            </span>
          </div>
          <div className="mx-auto max-w-[560px]">
            <PageCanvas docId={docId} bytes={bytes} pageIndex={page} />
          </div>
        </div>
      )}
    </Modal>
  );
}

// ─────────────────────────────────────────────────────────── side cards ──────

function WorkspaceCard() {
  const { mode, server, files, touchServer } = useSession();
  const now = useNow();
  const [busy, setBusy] = useState(false);
  const remaining = server.expiresAtLocal ? Math.max(0, Math.round((server.expiresAtLocal - now) / 1000)) : null;
  const pct = Math.min(100, (server.usedBytes / Math.max(1, server.maxBytes)) * 100);
  const idleMin = Math.round(server.idleMs / 60000);

  if (mode !== "server") {
    return (
      <section className="card p-4">
        <h3 className="flex items-center gap-2 text-sm font-bold text-abyss-900">
          <HardDrive className="h-4 w-4 text-emerald-600" /> Browser RAM mode
        </h3>
        <p className="mt-1.5 text-[12px] leading-relaxed text-slate-500">
          Your documents and every version live only in this tab&rsquo;s memory — 0 bytes uploaded. The history disappears
          when you clear the session, the inactivity timer fires, or the tab closes. Download the versions you need first.
        </p>
        {server.available === false ? (
          <p className="mt-2 text-[11px] text-slate-400">
            Temporary server workspace not detected on this host. Start <code className="font-mono">node server/index.mjs</code>{" "}
            to enable the {Math.round(server.maxBytes / (1024 * 1024))} MB / {idleMin}-minute workspace.
          </p>
        ) : null}
      </section>
    );
  }

  return (
    <section className="card p-4">
      <h3 className="flex items-center gap-2 text-sm font-bold text-abyss-900">
        <Cloud className="h-4 w-4 text-sky-600" /> Temporary server workspace
      </h3>
      <div className="mt-3">
        <div className="mb-1 flex items-center justify-between text-[11px] font-semibold text-slate-600">
          <span>Storage used (all versions)</span>
          <span className="tabular-nums">
            {formatBytes(server.usedBytes)} / {formatBytes(server.maxBytes, 0)}
          </span>
        </div>
        <div className="h-2 overflow-hidden rounded-full bg-slate-200">
          <div
            className={cn("h-full rounded-full", pct > 85 ? "bg-rose-500" : "bg-sky-600")}
            style={{ width: `${Math.max(1.5, pct)}%` }}
          />
        </div>
      </div>
      <div
        className={cn(
          "mt-3 flex items-center justify-between rounded-lg border px-3 py-2 text-xs",
          remaining !== null && remaining < 300 ? "border-rose-300 bg-rose-50 text-rose-800" : "border-slate-200 bg-slate-50 text-slate-600",
        )}
      >
        <span className="flex items-center gap-1.5 font-semibold">
          <Timer className="h-3.5 w-3.5" /> Auto-delete after {idleMin} min idle
        </span>
        <span className="font-bold tabular-nums">{remaining !== null && files.length ? formatClock(remaining) : "—"}</span>
      </div>
      <button
        className="btn-ghost mt-2 w-full text-xs"
        disabled={busy || !files.length}
        onClick={async () => {
          setBusy(true);
          try {
            await touchServer();
          } finally {
            setBusy(false);
          }
        }}
      >
        Reset the {idleMin}-minute timer
      </button>
      <p className="mt-2 text-[11px] leading-relaxed text-slate-400">
        Files are AES-256-GCM encrypted on the server with a key that exists only in its memory. Names are never written
        to disk. Closing the tab or pressing Clear Session deletes the workspace immediately.
      </p>
    </section>
  );
}

function ActivityCard({ events }: { events: DocEvent[] }) {
  return (
    <section className="card p-4">
      <h3 className="text-sm font-bold text-abyss-900">Activity log</h3>
      <p className="mt-0.5 text-[11px] text-slate-400">Every upload, edit, export, restore and download — newest first.</p>
      {events.length ? (
        <ul className="scroll-thin mt-3 max-h-[420px] space-y-1.5 overflow-y-auto pr-1">
          {events.slice(0, 120).map((e) => (
            <li key={e.id} className="rounded-lg border border-slate-100 bg-slate-50/70 px-2.5 py-1.5 text-[11px]">
              <div className="flex items-center gap-1.5">
                <Badge tone={toolTone(e.tool)}>{e.tool}</Badge>
                {e.versionN ? <span className="font-bold tabular-nums text-slate-500">v{e.versionN}</span> : null}
                <span className="ml-auto shrink-0 text-slate-400 tabular-nums">{stamp(e.at)}</span>
              </div>
              <div className="mt-1 font-medium text-slate-700">{e.label}</div>
              <div className="truncate text-slate-400">
                {e.fileName}
                {e.size ? ` · ${formatBytes(e.size)}` : ""}
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-3 text-xs text-slate-400">Nothing yet.</p>
      )}
    </section>
  );
}

function ChangelogCard() {
  return (
    <section className="card p-4">
      <h3 className="text-sm font-bold text-abyss-900">Application release notes</h3>
      <div className="mt-3 space-y-4">
        {CHANGELOG.map((r) => (
          <div key={r.version}>
            <div className="flex items-center gap-2">
              <Badge tone="ink">v{r.version}</Badge>
              <span className="text-xs font-bold text-slate-700">{r.title}</span>
            </div>
            <ul className="mt-1.5 list-disc space-y-1 pl-5 text-[11px] leading-relaxed text-slate-500">
              {r.items.map((it) => (
                <li key={it}>{it}</li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </section>
  );
}
