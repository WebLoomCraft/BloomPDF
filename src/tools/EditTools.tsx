import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Calendar,
  CheckSquare,
  Download,
  Eraser,
  Highlighter,
  MousePointer2,
  Flame,
  PenLine,
  Search,
  Type,
  Trash2,
  X,
} from "lucide-react";
import { useSession } from "../state/session";
import { TOOL_BY_ID } from "./registry";
import { ActionBar, OptionGroup, ToolLayout } from "../components/ToolLayout";
import { Badge, EmptyState, Notice, Progress, Select, Stat } from "../components/primitives";
import { PageCanvas, type PageMetrics } from "../components/PageCanvas";
import { burnAnnotations, redactDocument, type Annotation, type Rect } from "../lib/pdfTools";
import { publish } from "../lib/publisher";
import { findPhiRegions, findStringRegions, type Region } from "../lib/textLayout";
import { cn } from "../utils/cn";

type EditorTool = "select" | "text" | "check" | "date" | "highlight" | "signature" | "field";

const TOOL_PALETTE: { id: EditorTool; label: string; icon: typeof Type; hint: string }[] = [
  { id: "select", label: "Select", icon: MousePointer2, hint: "Move, edit or delete an existing mark" },
  { id: "text", label: "Text", icon: Type, hint: "Type free text anywhere on the page" },
  { id: "check", label: "Check", icon: CheckSquare, hint: "Tick a checkbox on a CMS-1500 or UB-04" },
  { id: "date", label: "Date stamp", icon: Calendar, hint: "Drop today's date" },
  { id: "highlight", label: "Highlight", icon: Highlighter, hint: "Semi-transparent highlight block" },
  { id: "signature", label: "Sign", icon: PenLine, hint: "Draw a signature and place it" },
  { id: "field", label: "Field", icon: PenLine, hint: "Boxed fill-in field" },
];

const HIGHLIGHT_COLOR: Record<string, string> = { "#0f172a": "#fde047", "#a16207": "#facc15" };

const DEFAULTS: Record<Exclude<EditorTool, "select">, { w: number; h: number }> = {
  text: { w: 190, h: 26 },
  check: { w: 20, h: 20 },
  date: { w: 120, h: 20 },
  highlight: { w: 170, h: 18 },
  signature: { w: 210, h: 62 },
  field: { w: 170, h: 26 },
};

// ─────────────────────────────────────────────────────────── Annotate ────────

export function AnnotateTool() {
  const { files, setProgress, progress, log } = useSession();
  const pdfs = files.filter((f) => f.kind === "pdf");
  const [sourceId, setSourceId] = useState("");
  const source = pdfs.find((f) => f.id === sourceId) ?? pdfs[0];

  const [pageIndex, setPageIndex] = useState(0);
  const [tool, setTool] = useState<EditorTool>("text");
  const [annotations, setAnnotations] = useState<Annotation[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [metrics, setMetrics] = useState<PageMetrics | null>(null);
  const [color, setColor] = useState("#0f172a");
  const [error, setError] = useState<string | null>(null);

  const overlayRef = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: string; dx: number; dy: number } | null>(null);

  useEffect(() => {
    setPageIndex(0);
    setAnnotations([]);
    setSelectedId(null);
    setEditingId(null);
  }, [source?.id, source?.rev]);

  useEffect(() => {
    if (pageIndex > (source?.pageCount ?? 1) - 1) setPageIndex(0);
  }, [pageIndex, source?.pageCount]);

  // Screen pixels → page points. Measured on demand so a resized window never uses a stale scale.
  const toPt = useCallback(
    (clientX: number, clientY: number) => {
      const box = overlayRef.current!.getBoundingClientRect();
      const scale = metrics && box.width ? metrics.width / box.width : 1;
      return {
        x: (clientX - box.left) * scale,
        y: (clientY - box.top) * scale,
      };
    },
    [metrics],
  );

  // Delete / Backspace removes the selected mark (unless the user is typing somewhere).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!selectedId || editingId) return;
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable)) return;
      if (e.key === "Delete" || e.key === "Backspace") {
        e.preventDefault();
        setAnnotations((prev) => prev.filter((a) => a.id !== selectedId));
        setSelectedId(null);
      } else if (e.key === "Escape") {
        setSelectedId(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selectedId, editingId]);

  const editable = (a: Annotation) => a.kind === "text" || a.kind === "date" || a.kind === "field" || a.kind === "signature";

  const pageAnnotations = useMemo(
    () => annotations.filter((a) => a.pageIndex === pageIndex),
    [annotations, pageIndex],
  );

  const createAt = (clientX: number, clientY: number) => {
    if (!source || tool === "select") return;
    const p = toPt(clientX, clientY);
    const size = DEFAULTS[tool as Exclude<EditorTool, "select">];
    const clamp = (v: number, max: number | undefined) => Math.max(0, max === undefined ? v : Math.min(v, max));
    const ann: Annotation = {
      id: `a${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`,
      kind: tool,
      pageIndex,
      x: clamp(p.x - size.w / 2, metrics ? metrics.width - size.w : undefined),
      y: clamp(p.y - size.h / 2, metrics ? metrics.height - size.h : undefined),
      w: size.w,
      h: size.h,
      text: tool === "date" ? new Date().toLocaleDateString() : tool === "text" ? "" : tool === "field" ? "" : undefined,
      size: tool === "check" ? 16 : 12,
      // A highlight in the default ink would be a translucent black box — easy to mistake for a
      // (non-)redaction. Highlights get marker yellow unless a colour was picked deliberately.
      color: tool === "highlight" ? HIGHLIGHT_COLOR[color] ?? color : color,
    };
    setAnnotations((prev) => [...prev, ann]);
    setSelectedId(ann.id);
    if (tool === "text" || tool === "date" || tool === "field" || tool === "signature") {
      setEditingId(ann.id);
    }
    setTool("select");
  };

  const onPointerDown = (e: React.PointerEvent) => {
    const target = e.target as HTMLElement;
    const id = target.closest("[data-ann-id]")?.getAttribute("data-ann-id");
    if (id) {
      setSelectedId(id);
      const ann = annotations.find((a) => a.id === id);
      if (ann) {
        // Remember where inside the mark it was grabbed (in page points) so it does not jump.
        const p = toPt(e.clientX, e.clientY);
        drag.current = { id, dx: p.x - ann.x, dy: p.y - ann.y };
        (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
      }
      return;
    }
    if (tool === "select") {
      setSelectedId(null);
      return;
    }
    createAt(e.clientX, e.clientY);
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const p = toPt(e.clientX, e.clientY);
    const maxX = metrics?.width ?? Infinity;
    const maxY = metrics?.height ?? Infinity;
    setAnnotations((prev) =>
      prev.map((a) =>
        a.id === d.id
          ? {
              ...a,
              x: Math.min(Math.max(0, p.x - d.dx), Math.max(0, maxX - a.w)),
              y: Math.min(Math.max(0, p.y - d.dy), Math.max(0, maxY - a.h)),
            }
          : a,
      ),
    );
  };

  const onDoubleClick = (e: React.MouseEvent) => {
    const id = (e.target as HTMLElement).closest("[data-ann-id]")?.getAttribute("data-ann-id");
    const ann = id ? annotations.find((a) => a.id === id) : undefined;
    if (ann && editable(ann)) {
      setSelectedId(ann.id);
      setEditingId(ann.id);
    }
  };

  const onPointerUp = () => {
    drag.current = null;
  };

  const update = (id: string, patch: Partial<Annotation>) =>
    setAnnotations((prev) => prev.map((a) => (a.id === id ? { ...a, ...patch } : a)));

  const exportPdf = async () => {
    if (!source) return;
    setError(null);
    if (!annotations.length) {
      setError("Place at least one mark on the page first.");
      return;
    }
    const unsigned = annotations.filter((a) => a.kind === "signature" && !a.dataUrl);
    if (unsigned.length) {
      setError(
        `${unsigned.length} signature box(es) have not been drawn yet (page ${Array.from(new Set(unsigned.map((a) => a.pageIndex + 1))).join(", ")}). Double-click a box to sign it, or delete it.`,
      );
      return;
    }
    try {
      setProgress({ pct: 4, message: "Burning annotations into the content stream…" });
      const bytes = await burnAnnotations(source.bytes, annotations, (pct, message) =>
        setProgress({ pct, message }),
      );
      setProgress(null);
      await publish({ tool: "annotate", sourceId: source.id, bytes, label: `Burned ${annotations.length} annotation(s) into the page content` });
      log(
        `Burned ${annotations.length} annotation(s) into ${source.name} as real PDF operators. Blob URL revoked after download.`,
        "ok",
      );
    } catch (err) {
      setProgress(null);
      setError(err instanceof Error ? err.message : "Could not burn annotations.");
    }
  };

  const editing = annotations.find((a) => a.id === editingId);

  return (
    <ToolLayout
      tool={TOOL_BY_ID.annotate}
      main={
        <div className="card p-4">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <button
                className="btn-ghost px-2.5 py-1 text-xs"
                onClick={() => setPageIndex((i) => Math.max(0, i - 1))}
                disabled={pageIndex === 0}
              >
                Prev
              </button>
              <span className="text-xs font-bold tabular-nums text-slate-600">
                Page {pageIndex + 1} / {source?.pageCount ?? 0}
              </span>
              <button
                className="btn-ghost px-2.5 py-1 text-xs"
                onClick={() => setPageIndex((i) => Math.min((source?.pageCount ?? 1) - 1, i + 1))}
                disabled={!source || pageIndex >= source.pageCount - 1}
              >
                Next
              </button>
            </div>
            <div className="flex items-center gap-2">
              <Badge tone="teal">{pageAnnotations.length} mark(s) on this page</Badge>
              <Badge tone="slate">{annotations.length} total</Badge>
            </div>
          </div>

          <div className="mb-3 flex flex-wrap gap-1.5">
            {TOOL_PALETTE.map((t) => {
              const Icon = t.id === "field" ? Type : t.icon;
              return (
                <button
                  key={t.id}
                  title={t.hint}
                  onClick={() => setTool(t.id)}
                  className={cn(
                    "flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition",
                    tool === t.id
                      ? "border-teal-500 bg-teal-50 text-teal-800 ring-1 ring-teal-500/30"
                      : "border-slate-200 bg-white text-slate-600 hover:border-abyss-300",
                  )}
                >
                  <Icon className="h-3.5 w-3.5" />
                  {t.label}
                </button>
              );
            })}
          </div>

          {source ? (
            <div className="relative mx-auto max-w-[680px]">
              <PageCanvas
                docId={`${source.id}#${source.rev}`}
                bytes={source.bytes}
                pageIndex={pageIndex}
                onMetrics={setMetrics}
              />
              <div
                ref={overlayRef}
                onPointerDown={onPointerDown}
                onPointerMove={onPointerMove}
                onPointerUp={onPointerUp}
                onPointerCancel={onPointerUp}
                onDoubleClick={onDoubleClick}
                className={cn(
                  // container-type makes the cqw font sizes below relative to the page, not the viewport
                  "absolute inset-0 touch-none [container-type:inline-size]",
                  tool !== "select" ? "cursor-crosshair" : "cursor-default",
                )}
              >
                {pageAnnotations.map((a) => (
                  <div
                    key={a.id}
                    data-ann-id={a.id}
                    title={editable(a) ? "Drag to move · double-click to edit · Delete to remove" : "Drag to move · Delete to remove"}
                    className={cn(
                      "absolute box-border cursor-move select-none",
                      selectedId === a.id ? "outline-2 outline-teal-500 outline-dashed" : "",
                    )}
                    style={{
                      left: `${(a.x / (metrics?.width || 1)) * 100}%`,
                      top: `${(a.y / (metrics?.height || 1)) * 100}%`,
                      width: `${(a.w / (metrics?.width || 1)) * 100}%`,
                      height: `${(a.h / (metrics?.height || 1)) * 100}%`,
                    }}
                  >
                    {a.kind === "highlight" ? (
                      <div className="h-full w-full rounded-sm" style={{ background: a.color, opacity: 0.42 }} />
                    ) : a.kind === "signature" ? (
                      a.dataUrl ? (
                        <img src={a.dataUrl} alt="signature" className="h-full w-full object-contain" />
                      ) : (
                        <div className="flex h-full w-full items-center justify-center rounded border border-dashed border-slate-400 bg-white/70 text-[10px] text-slate-500">
                          draw signature
                        </div>
                      )
                    ) : a.kind === "check" ? (
                      <div className="flex h-full w-full items-center justify-center" style={{ color: a.color }}>
                        <CheckSquare className="h-full w-full" />
                      </div>
                    ) : a.kind === "field" ? (
                      <div
                        className="flex h-full w-full items-center overflow-hidden rounded border border-slate-500/70 bg-white/85 px-1 leading-tight text-slate-800"
                        style={{ fontSize: `${((a.size ?? 11) / (metrics?.width || 1)) * 100}cqw` }}
                      >
                        {a.text || <span className="text-slate-400">double-click to edit</span>}
                      </div>
                    ) : (
                      <div
                        className="flex h-full w-full items-start overflow-hidden leading-tight"
                        style={{
                          color: a.color,
                          fontSize: `${((a.size ?? 12) / (metrics?.width || 1)) * 100}cqw`,
                        }}
                      >
                        {a.text || <span className="text-slate-400">double-click to edit</span>}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          ) : (
            <EmptyState icon={<Type className="h-6 w-6" />} title="Nothing to annotate">
              Load a claim packet or an EOB, then place text, checkmarks, date stamps or a drawn signature.
            </EmptyState>
          )}
        </div>
      }
      aside={
        <div className="space-y-3">
          {progress ? (
            <div className="card p-4">
              <Progress pct={progress.pct} message={progress.message} />
            </div>
          ) : null}
          {error ? <Notice tone="error">{error}</Notice> : null}

          <OptionGroup title="Source">
            <Select
              value={source?.id ?? ""}
              onChange={setSourceId}
              options={pdfs.map((f) => ({ value: f.id, label: `${f.name} · ${f.pageCount}p` }))}
            />
          </OptionGroup>

          <OptionGroup title="Mark colour">
            <div className="flex gap-2">
              {["#0f172a", "#0f766e", "#1d4ed8", "#b91c1c", "#a16207", "#7c3aed"].map((c) => (
                <button
                  key={c}
                  onClick={() => setColor(c)}
                  aria-label={c}
                  className={cn(
                    "h-7 w-7 rounded-full border-2 transition",
                    color === c ? "border-abyss-800 scale-110" : "border-white",
                  )}
                  style={{ background: c, boxShadow: "0 0 0 1px rgba(0,0,0,.12)" }}
                />
              ))}
            </div>
          </OptionGroup>

          <OptionGroup title="Marks on this page">
            {pageAnnotations.length ? (
              <ul className="space-y-1.5">
                {pageAnnotations.map((a) => (
                  <li
                    key={a.id}
                    className={cn(
                      "flex items-center gap-2 rounded-lg border px-2 py-1.5 text-xs",
                      selectedId === a.id ? "border-teal-400 bg-teal-50" : "border-slate-200",
                    )}
                  >
                    <button className="min-w-0 flex-1 truncate text-left" onClick={() => setSelectedId(a.id)}>
                      <span className="font-bold text-slate-600 capitalize">{a.kind}</span>{" "}
                      <span className="text-slate-400">
                        {a.text
                          ? a.text.slice(0, 24)
                          : a.kind === "highlight" || a.kind === "check"
                            ? a.kind
                            : a.kind === "signature"
                              ? a.dataUrl
                                ? "signed"
                                : "not drawn yet"
                              : "empty"}
                      </span>
                    </button>
                    {editable(a) ? (
                      <button
                        className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-abyss-700"
                        onClick={() => {
                          setSelectedId(a.id);
                          setEditingId(a.id);
                        }}
                        aria-label="Edit mark"
                        title="Edit"
                      >
                        <PenLine className="h-3.5 w-3.5" />
                      </button>
                    ) : null}
                    <button
                      className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                      onClick={() => setAnnotations((prev) => prev.filter((x) => x.id !== a.id))}
                      aria-label="Delete mark"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-xs text-slate-400">Nothing placed yet. Pick a tool, then click the page.</p>
            )}
          </OptionGroup>

          <ActionBar note="Marks are written as real PDF drawing operators, so they stay selectable and print correctly — not as a screenshot overlay.">
            <button className="btn-primary flex-1" disabled={!source} onClick={() => void exportPdf()}>
              <Download className="h-4 w-4" /> Burn & download
            </button>
          </ActionBar>
        </div>
      }
      extra={
        editing ? (
          <EditModal
            annotation={editing}
            onClose={() => setEditingId(null)}
            onSave={(patch) => {
              update(editing.id, patch);
              setEditingId(null);
            }}
          />
        ) : null
      }
    />
  );
}

function EditModal({
  annotation,
  onClose,
  onSave,
}: {
  annotation: Annotation;
  onClose: () => void;
  onSave: (patch: Partial<Annotation>) => void;
}) {
  const [text, setText] = useState(annotation.text ?? "");
  const [size, setSize] = useState(annotation.size ?? 12);
  const [padRef, setPadRef] = useState<HTMLCanvasElement | null>(null);
  const [inked, setInked] = useState(false);
  const drawing = useRef(false);

  const pointer = (e: React.PointerEvent, start = false) => {
    const canvas = padRef;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const ctx = canvas.getContext("2d")!;
    const x = ((e.clientX - rect.left) / rect.width) * canvas.width;
    const y = ((e.clientY - rect.top) / rect.height) * canvas.height;
    if (start) {
      drawing.current = true;
      ctx.beginPath();
      ctx.moveTo(x, y);
    } else if (drawing.current) {
      ctx.lineWidth = 3.2;
      ctx.lineCap = "round";
      ctx.strokeStyle = "#0f172a";
      ctx.lineTo(x, y);
      ctx.stroke();
      if (!inked) setInked(true);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-abyss-950/45 backdrop-blur-sm" onClick={onClose} />
      <div className="card animate-rise relative z-10 w-full max-w-md p-5">
        <div className="mb-3 flex items-center justify-between">
          <h3 className="text-base font-bold text-abyss-900">
            {annotation.kind === "signature" ? "Draw signature" : `Edit ${annotation.kind}`}
          </h3>
          <button onClick={onClose} className="rounded p-1 text-slate-400 hover:bg-slate-100">
            <X className="h-4 w-4" />
          </button>
        </div>

        {annotation.kind === "signature" ? (
          <div>
            <canvas
              ref={setPadRef}
              width={600}
              height={220}
              className="w-full cursor-crosshair rounded-xl border border-dashed border-slate-300 bg-slate-50"
              onPointerDown={(e) => {
                e.currentTarget.setPointerCapture?.(e.pointerId);
                pointer(e, true);
              }}
              onPointerMove={(e) => pointer(e)}
              onPointerUp={() => (drawing.current = false)}
              onPointerLeave={() => (drawing.current = false)}
            />
            <div className="mt-2 flex justify-between text-[11px] text-slate-400">
              <span>Sign inside the box with a mouse, pen or finger.</span>
              <button
                className="font-semibold text-abyss-700 hover:underline"
                onClick={() => {
                  const ctx = padRef?.getContext("2d");
                  if (padRef && ctx) ctx.clearRect(0, 0, padRef.width, padRef.height);
                  setInked(false);
                }}
              >
                Clear
              </button>
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            <textarea
              className="input min-h-24"
              value={text}
              autoFocus
              onChange={(e) => setText(e.target.value)}
              placeholder={
                annotation.kind === "field"
                  ? "Field value, e.g. DOS 01/15/2026"
                  : annotation.kind === "date"
                    ? "01/15/2026"
                    : "Text to place on the page"
              }
            />
            <label className="block">
              <span className="field-label">Font size — {size} pt</span>
              <input
                type="range"
                min={7}
                max={28}
                value={size}
                onChange={(e) => setSize(Number(e.target.value))}
                className="w-full accent-teal-700"
              />
            </label>
          </div>
        )}

        <div className="mt-4 flex gap-2">
          <button className="btn-ghost flex-1" onClick={onClose}>
            Cancel
          </button>
          <button
            className="btn-accent flex-1"
            disabled={annotation.kind === "signature" && !inked}
            title={annotation.kind === "signature" && !inked ? "Draw your signature first" : undefined}
            onClick={() => {
              if (annotation.kind === "signature" && padRef) {
                onSave({ dataUrl: padRef.toDataURL("image/png") });
              } else {
                onSave({ text, size });
              }
            }}
          >
            Save
          </button>
        </div>
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────── Redact ─────────

interface RedactBox extends Rect {
  id: string;
  value: string;
  kind: string;
  auto?: boolean;
}

export function RedactTool() {
  const { files, setProgress, progress, log } = useSession();
  const pdfs = files.filter((f) => f.kind === "pdf");
  const [sourceId, setSourceId] = useState("");
  const source = pdfs.find((f) => f.id === sourceId) ?? pdfs[0];

  const [pageIndex, setPageIndex] = useState(0);
  const [boxes, setBoxes] = useState<Record<number, RedactBox[]>>({});
  const [drawing, setDrawing] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const [metrics, setMetrics] = useState<PageMetrics | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [scanning, setScanning] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [query, setQuery] = useState("");

  const overlayRef = useRef<HTMLDivElement>(null);
  const pageBoxes = boxes[pageIndex] ?? [];

  const totalBoxes = useMemo(
    () => Object.values(boxes).reduce((n, list) => n + list.length, 0),
    [boxes],
  );

  // Boxes belong to one specific set of bytes. Switching document (or a new version of it)
  // must never carry them over — they would be burned onto the wrong pages.
  useEffect(() => {
    setBoxes({});
    setPageIndex(0);
    setConfirming(false);
  }, [source?.id, source?.rev]);

  useEffect(() => {
    if (pageIndex > (source?.pageCount ?? 1) - 1) setPageIndex(0);
  }, [pageIndex, source?.pageCount]);

  useEffect(() => {
    setDrawing(null);
  }, [pageIndex, source?.id, source?.rev]);

  const rel = (e: React.PointerEvent) => {
    const box = overlayRef.current!.getBoundingClientRect();
    const scale = metrics && box.width ? metrics.width / box.width : 1;
    const clamp = (v: number, max: number | undefined) => Math.max(0, max === undefined ? v : Math.min(v, max));
    return {
      x: clamp((e.clientX - box.left) * scale, metrics?.width),
      y: clamp((e.clientY - box.top) * scale, metrics?.height),
    };
  };

  /** Add detected regions without mutating previous state and without duplicating boxes already queued. */
  const addRegions = (found: Region[], idPrefix: string) => {
    setBoxes((prev) => {
      const next: Record<number, RedactBox[]> = { ...prev };
      for (const r of found) {
        const list = next[r.pageIndex] ? [...next[r.pageIndex]] : [];
        const dup = list.some(
          (b) => Math.abs(b.x - r.rect.x) < 0.5 && Math.abs(b.y - r.rect.y) < 0.5 && Math.abs(b.w - r.rect.w) < 0.5 && Math.abs(b.h - r.rect.h) < 0.5,
        );
        if (dup) continue;
        list.push({
          id: `${idPrefix}-${r.pageIndex}-${list.length}-${Math.random().toString(36).slice(2, 7)}`,
          x: r.rect.x,
          y: r.rect.y,
          w: r.rect.w,
          h: r.rect.h,
          value: r.value,
          kind: r.kind,
          auto: true,
        });
        next[r.pageIndex] = list;
      }
      return next;
    });
  };

  const finishDraw = () => {
    if (!drawing) return;
    const x = Math.min(drawing.x0, drawing.x1);
    const y = Math.min(drawing.y0, drawing.y1);
    const w = Math.abs(drawing.x1 - drawing.x0);
    const h = Math.abs(drawing.y1 - drawing.y0);
    setDrawing(null);
    if (w < 6 || h < 4) return;
    setBoxes((prev) => ({
      ...prev,
      [pageIndex]: [
        ...(prev[pageIndex] ?? []),
        { id: `b${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`, x, y, w, h, value: "manual", kind: "manual" },
      ],
    }));
  };

  const scanPhi = async () => {
    if (!source) return;
    setScanning(true);
    setError(null);
    try {
      setProgress({ pct: 2, message: "Reading the text layer…" });
      const found = await findPhiRegions(source.bytes, (pct, message) => setProgress({ pct, message }));
      setProgress(null);
      addRegions(found.regions, "auto");
      const pages = new Set(found.regions.map((r) => r.pageIndex + 1));
      log(
        found.regions.length
          ? `PHI scan marked ${found.regions.length} candidate region(s) on page(s) ${Array.from(pages).sort((a, b) => a - b).join(", ")}${
              found.wholeItems ? ` · ${found.wholeItems} on rotated/vertical text were boxed as whole text runs` : ""
            }. Review every page before burning — names and free text are not detected.`
          : "PHI scan found no structured identifiers in the text layer. Scanned pages have no text layer — mark them by hand.",
        found.regions.length ? "ok" : "warn",
      );
    } catch (err) {
      setProgress(null);
      setError(err instanceof Error ? err.message : "Scan failed.");
    } finally {
      setScanning(false);
    }
  };

  const searchAndMark = async () => {
    if (!source || !query.trim()) return;
    setError(null);
    try {
      setProgress({ pct: 2, message: "Locating matches…" });
      const found = await findStringRegions(source.bytes, query.trim());
      setProgress(null);
      addRegions(
        found.map((r) => ({ ...r, kind: "search" })),
        "q",
      );
      log(
        found.length
          ? `Marked ${found.length} occurrence(s) of the search text.`
          : "No occurrences of the search text in the text layer (scanned pages need manual boxes).",
        found.length ? "ok" : "warn",
      );
    } catch (err) {
      setProgress(null);
      setError(err instanceof Error ? err.message : "Search failed.");
    }
  };

  const burn = async () => {
    if (!source) return;
    setError(null);
    try {
      setProgress({ pct: 3, message: "Rasterising and rewriting affected pages…" });
      const payload: Record<number, Rect[]> = {};
      for (const [k, list] of Object.entries(boxes)) {
        payload[Number(k)] = list.map(({ x, y, w, h }) => ({ x, y, w, h }));
      }
      const out = await redactDocument(source.bytes, { boxes: payload, fill: [0.06, 0.09, 0.1] }, (pct, message) =>
        setProgress({ pct, message }),
      );
      setProgress(null);
      await publish({ tool: "redact", sourceId: source.id, bytes: out.bytes, label: `Permanent redaction · ${out.redactedPages.length} page(s) rasterised` });
      setBoxes({});
      setConfirming(false);
      log(
        `PERMANENT redaction applied to page(s) ${out.redactedPages.map((p) => p + 1).join(", ")}. Those pages were rasterised and rebuilt as image-only pages — the original text operators no longer exist.${
          out.alsoRasterized.length
            ? ` Page(s) ${out.alsoRasterized.map((p) => p + 1).join(", ")} share content with a redacted page that could not be separated, so they were converted to images as well.`
            : ""
        }`,
        "ok",
      );
    } catch (err) {
      setProgress(null);
      setError(err instanceof Error ? err.message : "Redaction failed.");
    }
  };

  return (
    <ToolLayout
      tool={TOOL_BY_ID.redact}
      main={
        <div className="card p-4">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <button
                className="btn-ghost px-2.5 py-1 text-xs"
                onClick={() => setPageIndex((i) => Math.max(0, i - 1))}
                disabled={pageIndex === 0}
              >
                Prev
              </button>
              <span className="text-xs font-bold tabular-nums text-slate-600">
                Page {pageIndex + 1} / {source?.pageCount ?? 0}
              </span>
              <button
                className="btn-ghost px-2.5 py-1 text-xs"
                onClick={() => setPageIndex((i) => Math.min((source?.pageCount ?? 1) - 1, i + 1))}
                disabled={!source || pageIndex >= source.pageCount - 1}
              >
                Next
              </button>
            </div>
            <div className="flex items-center gap-2">
              <Badge tone={totalBoxes ? "rose" : "slate"}>{totalBoxes} box(es) queued</Badge>
            </div>
          </div>

          {source ? (
            <div className="relative mx-auto max-w-[680px]">
              <PageCanvas
                docId={`${source.id}#${source.rev}`}
                bytes={source.bytes}
                pageIndex={pageIndex}
                onMetrics={setMetrics}
              />
              <div
                ref={overlayRef}
                className="absolute inset-0 cursor-crosshair touch-none"
                onPointerDown={(e) => {
                  if ((e.target as HTMLElement).closest("button")) return;
                  e.currentTarget.setPointerCapture?.(e.pointerId);
                  const p = rel(e);
                  setDrawing({ x0: p.x, y0: p.y, x1: p.x, y1: p.y });
                }}
                onPointerMove={(e) => {
                  if (!drawing) return;
                  const p = rel(e);
                  setDrawing((d) => (d ? { ...d, x1: p.x, y1: p.y } : d));
                }}
                onPointerUp={finishDraw}
                onPointerLeave={finishDraw}
              >
                {pageBoxes.map((b) => (
                  <div
                    key={b.id}
                    className={cn(
                      "group absolute border border-dashed",
                      b.auto ? "border-rose-500 bg-rose-600/45" : "border-abyss-700 bg-abyss-900/80",
                    )}
                    style={{
                      left: `${(b.x / (metrics?.width || 1)) * 100}%`,
                      top: `${(b.y / (metrics?.height || 1)) * 100}%`,
                      width: `${(b.w / (metrics?.width || 1)) * 100}%`,
                      height: `${(b.h / (metrics?.height || 1)) * 100}%`,
                    }}
                    title={`${b.kind}: ${b.value}`}
                  >
                    <button
                      onClick={() =>
                        setBoxes((prev) => ({
                          ...prev,
                          [pageIndex]: prev[pageIndex].filter((x) => x.id !== b.id),
                        }))
                      }
                      className="absolute -top-2.5 -right-2.5 hidden h-5 w-5 items-center justify-center rounded-full bg-white text-rose-600 shadow group-hover:flex"
                      aria-label="Remove box"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                ))}
                {drawing ? (
                  <div
                    className="absolute border-2 border-abyss-800 bg-abyss-900/50"
                    style={{
                      left: `${(Math.min(drawing.x0, drawing.x1) / (metrics?.width || 1)) * 100}%`,
                      top: `${(Math.min(drawing.y0, drawing.y1) / (metrics?.height || 1)) * 100}%`,
                      width: `${(Math.abs(drawing.x1 - drawing.x0) / (metrics?.width || 1)) * 100}%`,
                      height: `${(Math.abs(drawing.y1 - drawing.y0) / (metrics?.height || 1)) * 100}%`,
                    }}
                  />
                ) : null}
              </div>
            </div>
          ) : (
            <EmptyState icon={<Eraser className="h-6 w-6" />} title="No document loaded">
              Load the EOB, fax or attachment you need to scrub, then drag a box over each PHI region.
            </EmptyState>
          )}
        </div>
      }
      aside={
        <div className="space-y-3">
          {progress ? (
            <div className="card p-4">
              <Progress pct={progress.pct} message={progress.message} />
            </div>
          ) : null}
          {error ? <Notice tone="error">{error}</Notice> : null}

          <Notice tone="warn" title="Destructive by design">
            Marked pages are rasterised, the boxes are painted into the pixels, and the page is rebuilt as an
            image-only page. Text, vectors and hidden layers under the box are <strong>gone</strong> — not
            covered up.
          </Notice>

          <OptionGroup title="Source">
            <Select
              value={source?.id ?? ""}
              onChange={setSourceId}
              options={pdfs.map((f) => ({ value: f.id, label: `${f.name} · ${f.pageCount}p` }))}
            />
            <button className="btn-ghost w-full text-xs" onClick={() => void scanPhi()} disabled={!source || scanning}>
              <Search className="h-3.5 w-3.5" /> Auto-detect PHI in text layer
            </button>
          </OptionGroup>

          <OptionGroup title="Find & mark" desc="Mark every occurrence of a specific string — a patient name, an MRN, a payer ID — across all pages.">
            <input
              className="input"
              placeholder="e.g. Jordan Alvarez"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            <button className="btn-ghost w-full text-xs" onClick={() => void searchAndMark()} disabled={!source}>
              Mark all occurrences
            </button>
          </OptionGroup>

          <OptionGroup title="Queued redactions">
            {totalBoxes ? (
              <div className="space-y-2">
                <div className="grid grid-cols-2 gap-2">
                  <Stat label="Pages" value={Object.values(boxes).filter((l) => l.length).length} tone="rose" />
                  <Stat label="Regions" value={totalBoxes} tone="rose" />
                </div>
                <div className="max-h-40 space-y-1 overflow-y-auto scroll-thin pr-1">
                  {Object.entries(boxes)
                    .flatMap(([p, list]) => list.map((b) => ({ p: Number(p), b })))
                    .slice(0, 60)
                    .map(({ p, b }) => (
                      <div key={b.id} className="flex items-center gap-2 rounded-lg border border-slate-200 px-2 py-1 text-[11px]">
                        <span className="font-bold tabular-nums text-slate-500">p{p + 1}</span>
                        <span className="min-w-0 flex-1 truncate text-slate-600">{b.value}</span>
                        <span className="shrink-0 text-slate-400">{b.kind}</span>
                        <button
                          onClick={() =>
                            setBoxes((prev) => ({ ...prev, [p]: prev[p].filter((x) => x.id !== b.id) }))
                          }
                          className="shrink-0 text-slate-400 hover:text-rose-600"
                          aria-label="Remove"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </div>
                    ))}
                </div>
                <button className="btn-ghost w-full text-xs" onClick={() => setBoxes({})}>
                  Clear all boxes
                </button>
              </div>
            ) : (
              <p className="text-xs text-slate-400">
                Drag on the page to draw a box, or run the PHI scan to mark candidates automatically.
              </p>
            )}
          </OptionGroup>

          <ActionBar note="After export, run pdftotext over the output and grep for the original strings — you will find nothing, because the operators were destroyed.">
            <button
              className="btn-primary flex-1"
              disabled={!source || !totalBoxes}
              onClick={() => setConfirming(true)}
            >
              <Eraser className="h-4 w-4" /> Burn redactions
            </button>
          </ActionBar>
        </div>
      }
      extra={
        confirming ? (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
            <div className="absolute inset-0 bg-abyss-950/50 backdrop-blur-sm" onClick={() => setConfirming(false)} />
            <div className="card animate-rise relative z-10 w-full max-w-md p-5">
              <h3 className="text-base font-bold text-abyss-900">Burn {totalBoxes} redaction(s)?</h3>
              <p className="mt-2 text-[13px] leading-relaxed text-slate-600">
                {Object.values(boxes).filter((l) => l.length).length} page(s) will be rasterised and rebuilt. This
                cannot be undone inside ClearPacket — keep your source file if you may need the original.
              </p>
              <div className="mt-4 flex gap-2">
                <button className="btn-ghost flex-1" onClick={() => setConfirming(false)}>
                  Cancel
                </button>
                <button className="btn-danger flex-1" onClick={() => void burn()}>
                  <Flame className="h-4 w-4" /> Yes, burn it
                </button>
              </div>
            </div>
          </div>
        ) : null
      }
    />
  );
}
