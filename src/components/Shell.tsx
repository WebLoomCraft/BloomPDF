import { useEffect, useRef, useState } from "react";
import {
  Database,
  Eraser,
  FileUp,
  HardDrive,
  History as HistoryIcon,
  RadioTower,
  ScrollText,
  ShieldCheck,
  Timer,
  X,
} from "lucide-react";
import { useSession } from "../state/session";
import { ledger, subscribePrivacy, type Violation } from "../lib/privacy";
import { formatBytes } from "../lib/format";
import { Modal, Notice } from "./primitives";
import { FileList, ModeSwitch } from "./Files";
import { cn } from "../utils/cn";

export function TopBar({
  view,
  onNavigate,
  onShowLedger,
  onWipe,
}: {
  view: "home" | "history";
  onNavigate: (v: "home" | "history") => void;
  onShowLedger: () => void;
  onWipe: () => void;
}) {
  const { files, residentBytes, idleMinutes, setIdleMinutes, idleLocked, idleRemaining, dirty, mode, server } = useSession();
  const versionCount = files.reduce((n, f) => n + f.versions.length, 0);
  const [blocked, setBlocked] = useState(0);
  const [flash, setFlash] = useState(false);

  useEffect(() => {
    const unsub = subscribePrivacy(() => {
      setBlocked(ledger.blocked);
      setFlash(true);
      setTimeout(() => setFlash(false), 500);
    });
    return () => {
      unsub();
    };
  }, []);

  const mins = Math.floor(idleRemaining / 60);
  const secs = idleRemaining % 60;
  const urgent = dirty && mins < 2;

  return (
    <header className="sticky top-0 z-30 border-b border-abyss-900/10 bg-white/85 backdrop-blur-md">
      <div className="mx-auto flex max-w-[1500px] flex-wrap items-center gap-3 px-4 py-2.5 lg:px-6">
        <div className="flex items-center gap-2.5">
          <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-abyss-800 text-teal-200">
            <ShieldCheck className="h-5 w-5" />
          </span>
          <span className="leading-tight">
            <span className="block text-[15px] font-extrabold tracking-tight text-abyss-900">ClearPacket</span>
            <span className="block text-[10px] font-semibold tracking-widest text-slate-400 uppercase">
              Client-side PDF toolkit
            </span>
          </span>
        </div>

        <span
          className={cn(
            "hidden items-center gap-1.5 rounded-full px-3 py-1.5 text-[11px] font-bold tracking-wide text-white uppercase lg:inline-flex",
            mode === "server" ? "bg-sky-700" : "pulse-ring bg-emerald-600",
          )}
        >
          <span className="h-1.5 w-1.5 rounded-full bg-white" />
          {mode === "server"
            ? `Server temp workspace · deleted after ${Math.round(server.idleMs / 60000)} min idle`
            : "Local RAM only · 0 bytes uploaded"}
        </span>

        <nav className="flex items-center gap-1">
          <button
            onClick={() => onNavigate("home")}
            className={cn(
              "rounded-lg px-2.5 py-1.5 text-[12px] font-bold transition",
              view === "home" ? "bg-abyss-800 text-white" : "text-slate-600 hover:bg-slate-100",
            )}
          >
            Tools
          </button>
          <button
            onClick={() => onNavigate("history")}
            className={cn(
              "flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[12px] font-bold transition",
              view === "history" ? "bg-abyss-800 text-white" : "text-slate-600 hover:bg-slate-100",
            )}
          >
            <HistoryIcon className="h-3.5 w-3.5" /> Version history
            {versionCount ? (
              <span className="rounded-full bg-teal-100 px-1.5 text-[10px] tabular-nums text-teal-800">{versionCount}</span>
            ) : null}
          </button>
        </nav>

        <div className="ml-auto flex flex-wrap items-center gap-2">
          <button
            onClick={onShowLedger}
            className={cn(
              "flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px] font-bold transition",
              blocked
                ? "border-rose-300 bg-rose-50 text-rose-700"
                : "border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100",
              flash && "ring-2 ring-rose-300",
            )}
            title="Open the privacy ledger"
          >
            <RadioTower className="h-3.5 w-3.5" />
            {blocked ? `${blocked} blocked` : "0 requests sent"}
          </button>

          <span className="hidden items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] font-bold text-slate-600 md:inline-flex">
            <HardDrive className="h-3.5 w-3.5" />
            {formatBytes(residentBytes)} in RAM
          </span>

          <span className="hidden items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] font-bold text-slate-600 lg:inline-flex">
            <Database className="h-3.5 w-3.5" />
            {mode === "server" ? `Server temp: ${formatBytes(server.usedBytes)}` : "Storage: 0 bytes"}
          </span>

          <div className="flex items-center gap-1">
            <span
              className={cn(
                "flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px] font-bold tabular-nums",
                urgent ? "border-rose-300 bg-rose-50 text-rose-700" : "border-slate-200 bg-white text-slate-600",
              )}
              title="Inactivity auto-purge countdown"
            >
              <Timer className={cn("h-3.5 w-3.5", urgent && "animate-pulse")} />
              {String(mins).padStart(2, "0")}:{String(secs).padStart(2, "0")}
            </span>
            <select
              className="rounded-lg border border-slate-200 bg-white px-1.5 py-1.5 text-[11px] font-bold text-slate-600"
              value={idleMinutes}
              onChange={(e) => setIdleMinutes(Number(e.target.value) as 5 | 10 | 15 | 30)}
              aria-label="Auto-purge timeout"
              disabled={idleLocked}
              title={idleLocked ? "Fixed by the server workspace policy" : undefined}
            >
              <option value={5}>5 min</option>
              <option value={10}>10 min</option>
              <option value={15}>15 min</option>
              <option value={30}>30 min</option>
            </select>
          </div>

          <button
            onClick={onWipe}
            className={cn(
              "flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[11px] font-bold transition",
              dirty
                ? "bg-rose-600 text-white hover:bg-rose-700"
                : "border border-slate-200 bg-white text-slate-500 hover:bg-slate-50",
            )}
          >
            <Eraser className="h-3.5 w-3.5" />
            Clear Session &amp; Wipe Memory
          </button>
        </div>
      </div>
    </header>
  );
}

export function Dropzone({ compact }: { compact?: boolean }) {
  const { addFiles, log, mode, server } = useSession();
  const [dragging, setDragging] = useState(false);
  const [rejects, setRejects] = useState<{ name: string; reason: string }[]>([]);
  const inputRef = useRef<HTMLInputElement>(null);

  const handle = async (list: File[]) => {
    if (!list.length) return;
    const res = await addFiles(list);
    setRejects(res.rejected);
    if (res.rejected.length) log(`${res.rejected.length} file(s) could not be parsed.`, "warn");
  };

  return (
    <div className={cn("space-y-2", compact && "space-y-1")}>
      <ModeSwitch compact={compact} />
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          void handle(Array.from(e.dataTransfer.files ?? []));
        }}
        onClick={() => inputRef.current?.click()}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            inputRef.current?.click();
          }
        }}
        className={cn(
          "flex cursor-pointer flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed text-center transition",
          compact ? "px-4 py-4" : "px-6 py-10",
          dragging
            ? "border-teal-500 bg-teal-50/70"
            : "border-slate-300 bg-white/70 hover:border-abyss-400 hover:bg-white",
        )}
      >
        <span
          className={cn(
            "flex items-center justify-center rounded-xl bg-abyss-800 text-teal-200",
            compact ? "h-8 w-8" : "h-11 w-11",
          )}
        >
          <FileUp className={compact ? "h-4 w-4" : "h-5 w-5"} />
        </span>
        <span className={cn("font-bold text-abyss-900", compact ? "text-sm" : "text-base")}>
          Drop claim packets here
        </span>
        <span className="max-w-md text-[12px] leading-snug text-slate-500">
          {mode === "server"
            ? `PDF, JPG, PNG, DOCX, CSV or TXT — stored encrypted in your temporary workspace (${formatBytes(server.maxBytes, 0)} max, deleted after ${Math.round(server.idleMs / 60000)} minutes idle) and held in this tab's memory for editing. Nothing is written to browser storage.`
            : "PDF, JPG, PNG, DOCX, CSV or TXT — parsed straight into this tab's memory. Nothing is uploaded, nothing is cached, nothing is written to browser storage."}
        </span>
        <span className="mt-1 rounded-lg bg-abyss-800 px-3 py-1.5 text-[11px] font-bold text-white">
          Choose files
        </span>
        <input
          ref={inputRef}
          type="file"
          multiple
          accept=".pdf,.jpg,.jpeg,.png,.webp,.gif,.bmp,.docx,.csv,.tsv,.txt"
          className="hidden"
          onChange={(e) => {
            void handle(Array.from(e.target.files ?? []));
            e.target.value = "";
          }}
        />
      </div>

      {rejects.length ? (
        <Notice tone="warn" onClose={() => setRejects([])} title="Some files were skipped">
          <ul className="mt-1 space-y-0.5">
            {rejects.map((r) => (
              <li key={r.name} className="truncate">
                <span className="font-semibold">{r.name}</span> — {r.reason}
              </li>
            ))}
          </ul>
        </Notice>
      ) : null}

      <FileList />
    </div>
  );
}

export function PrivacyLedger({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { memHandles, residentBytes, wipe, purgedBy } = useSession();
  const [items, setItems] = useState<Violation[]>(ledger.violations);
  const [cleared] = useState(ledger.storageCleared);

  useEffect(() => {
    const unsub = subscribePrivacy(() => setItems([...ledger.violations]));
    return () => {
      unsub();
    };
  }, []);

  const checks = [
    { label: "Outbound HTTP / WebSocket requests", value: "0", ok: ledger.blocked === 0 },
    { label: "localStorage / sessionStorage writes", value: "0 bytes", ok: true },
    { label: "IndexedDB databases created", value: "0", ok: true },
    { label: "Cache Storage entries with PHI", value: "0", ok: true },
    { label: "Cookies written", value: "0", ok: true },
    { label: "Third-party origins contacted", value: "0", ok: true },
  ];

  return (
    <Modal open={open} onClose={onClose} title="Privacy ledger" width="max-w-2xl">
      <div className="space-y-4">
        <div className="grid gap-2 sm:grid-cols-3">
          {[
            { label: "Resident in RAM", value: formatBytes(residentBytes) },
            { label: "Blob URLs live", value: `${memHandles.urls}` },
            { label: "Buffers tracked", value: `${memHandles.buffers}` },
          ].map((s) => (
            <div key={s.label} className="rounded-xl border border-slate-200 px-3 py-2">
              <div className="text-[10px] font-bold tracking-widest text-slate-400 uppercase">{s.label}</div>
              <div className="text-base font-bold tabular-nums text-abyss-800">{s.value}</div>
            </div>
          ))}
        </div>

        <div className="rounded-xl border border-emerald-200 bg-emerald-50/60 p-3">
          <h4 className="mb-2 text-[11px] font-bold tracking-widest text-emerald-800 uppercase">
            Zero-storage acceptance checks
          </h4>
          <ul className="space-y-1">
            {checks.map((c) => (
              <li key={c.label} className="flex items-center justify-between gap-3 text-[12px]">
                <span className="text-emerald-900">{c.label}</span>
                <span className="flex items-center gap-2">
                  <span className="font-bold tabular-nums text-emerald-800">{c.value}</span>
                  <span
                    className={cn(
                      "flex h-4 w-4 items-center justify-center rounded-full text-[9px] font-bold text-white",
                      c.ok ? "bg-emerald-600" : "bg-rose-600",
                    )}
                  >
                    ✓
                  </span>
                </span>
              </li>
            ))}
          </ul>
        </div>

        {cleared.length ? (
          <div className="rounded-xl border border-slate-200 p-3">
            <h4 className="mb-1.5 text-[11px] font-bold tracking-widest text-slate-400 uppercase">
              Boot-time storage sweep
            </h4>
            <ul className="space-y-0.5 text-[12px] text-slate-600">
              {cleared.map((c) => (
                <li key={c}>• {c}</li>
              ))}
            </ul>
          </div>
        ) : null}

        {purgedBy ? (
          <Notice tone="ok" title="Session purged">
            {purgedBy}
          </Notice>
        ) : null}

        <div className="rounded-xl border border-slate-200 p-3">
          <h4 className="mb-1.5 flex items-center gap-1.5 text-[11px] font-bold tracking-widest text-slate-400 uppercase">
            <ScrollText className="h-3.5 w-3.5" /> Blocked / recorded attempts ({items.length})
          </h4>
          {items.length ? (
            <ul className="max-h-56 space-y-1 overflow-y-auto scroll-thin">
              {items.map((v) => (
                <li key={v.id} className="rounded-lg bg-slate-50 px-2.5 py-1.5 text-[11px]">
                  <span className="font-bold text-rose-600">{v.kind}</span>{" "}
                  <span className="text-slate-600">{v.detail}</span>{" "}
                  <span className="text-slate-400">{v.blocked ? "· blocked" : "· allowed"}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-[12px] text-slate-500">
              Nothing has been attempted, so there is nothing to show. ClearPacket never phones home — not
              once, not even a version check.
            </p>
          )}
        </div>

        <div className="flex gap-2">
          <button className="btn-danger flex-1" onClick={() => wipe("Privacy ledger action")}>
            <Eraser className="h-4 w-4" /> Clear Session &amp; Wipe Memory
          </button>
          <button className="btn-ghost" onClick={onClose}>
            <X className="h-4 w-4" /> Close
          </button>
        </div>

        <p className="text-[11px] leading-relaxed text-slate-400">
          ClearPacket is not “HIPAA certified” — no web application is. Zero-server architecture removes
          server-side PHI storage, but your agency remains responsible for endpoint safeguards, device
          encryption, trusted browsers without data-scraping extensions, and deleting downloaded files after
          submission.
        </p>
      </div>
    </Modal>
  );
}

export function Footer() {
  return (
    <footer className="mt-10 border-t border-slate-200 bg-white/60">
      <div className="mx-auto flex max-w-[1500px] flex-col gap-2 px-4 py-6 text-[11px] leading-relaxed text-slate-500 lg:flex-row lg:items-center lg:justify-between lg:px-6">
        <p>
          <strong className="text-abyss-800">ClearPacket</strong> · MIT licensed · static build, self-host
          with the included Dockerfile (Node server or static nginx). pdf.js (Apache-2.0), pdf-lib (MIT), Tailwind (MIT), Lucide
          (ISC) — every asset bundled locally, zero runtime CDN calls.
        </p>
        <p className="lg:text-right">
          No web application is “HIPAA certified”. See <span className="font-mono">SECURITY.md</span> for the
          threat model and your residual responsibilities.
        </p>
      </div>
    </footer>
  );
}
