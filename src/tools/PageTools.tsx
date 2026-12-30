import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ArrowDown,
  ArrowDownUp,
  ArrowUp,
  CheckSquare,
  Download,
  LayoutGrid,
  Package,
  Plus,
  RotateCcw,
  RotateCw,
  Scissors,
  Trash2,
  X,
} from "lucide-react";
import { useSession, type SessionFile } from "../state/session";
import { TOOL_BY_ID } from "./registry";
import { ActionBar, OptionGroup, ToolLayout } from "../components/ToolLayout";
import { PageGrid, type PageGridFile, type PageTileData } from "../components/PageGrid";
import { Notice, Progress, Select, Stat, Switch, EmptyState, Badge } from "../components/primitives";
import { buildFromPages, splitDocument, type PageRef, type SplitMode } from "../lib/pdfTools";
import { deliverZip } from "../lib/deliver";
import { publish } from "../lib/publisher";
import { formatBytes, parseRanges } from "../lib/format";

function pdfFilesOf(files: SessionFile[]): SessionFile[] {
  return files.filter((f) => f.kind === "pdf");
}

function buildTiles(files: SessionFile[]): PageTileData[] {
  const out: PageTileData[] = [];
  for (const f of files) {
    for (let i = 0; i < f.pageCount; i++) {
      out.push({ key: `${f.id}:${i}`, fileId: f.id, pageIndex: i, rotation: 0, label: f.name });
    }
  }
  return out;
}

/** Click toggles a page in or out of the selection. */
function toggler(setSelected: React.Dispatch<React.SetStateAction<Set<string>>>) {
  return (key: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
}

function fileMapOf(files: SessionFile[]): Record<string, PageGridFile> {
  const map: Record<string, PageGridFile> = {};
  for (const f of files) map[f.id] = { name: f.name, bytes: f.bytes, docKey: `${f.id}#${f.rev}` };
  return map;
}

// ─────────────────────────────────────────────────────────── Merge ───────────

export function MergeTool() {
  const { files, addFiles, setProgress, progress, log, removeFile } = useSession();
  const pdfs = pdfFilesOf(files).filter((f) => !f.derived);
  const [tiles, setTiles] = useState<PageTileData[]>(() => buildTiles(pdfs));
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const toggleSelect = toggler(setSelected);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ before: number; after: number } | null>(null);

  const syncKey = pdfs.map((f) => `${f.id}:${f.rev}:${f.pageCount}`).join("|");
  useEffect(() => {
    setTiles((prev) => {
      const fresh = buildTiles(pdfs);
      const valid = new Set(fresh.map((t) => t.key));
      const kept = prev.filter((t) => valid.has(t.key));
      const have = new Set(kept.map((t) => t.key));
      const added = fresh.filter((t) => !have.has(t.key));
      if (kept.length === prev.length && !added.length) return prev;
      return [...kept, ...added];
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [syncKey]);

  // `pdfs` is a new array every render; key the memo on what actually matters.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const fileMap = useMemo(() => fileMapOf(pdfs), [syncKey]);

  const move = useCallback((from: number, to: number) => {
    setTiles((prev) => {
      const next = [...prev];
      const [item] = next.splice(from, 1);
      next.splice(to, 0, item);
      return next;
    });
  }, []);

  /**
   * Move every page of one document past the neighbouring document's pages. The document's
   * pages are gathered into one block (keeping their relative order), even if they had been
   * dragged apart.
   */
  const moveFile = (id: string, dir: -1 | 1) => {
    setTiles((prev) => {
      const block = prev.filter((t) => t.fileId === id);
      if (!block.length) return prev;
      const rest = prev.filter((t) => t.fileId !== id);
      const first = prev.findIndex((t) => t.fileId === id);
      // Where the block currently sits among the other tiles.
      const at = prev.slice(0, first).filter((t) => t.fileId !== id).length;
      let insert: number;
      if (dir < 0) {
        if (at === 0) return prev;
        const neighbour = rest[at - 1].fileId;
        insert = at - 1;
        while (insert > 0 && rest[insert - 1].fileId === neighbour) insert--;
      } else {
        if (at >= rest.length) return prev;
        const neighbour = rest[at].fileId;
        insert = at + 1;
        while (insert < rest.length && rest[insert].fileId === neighbour) insert++;
      }
      return [...rest.slice(0, insert), ...block, ...rest.slice(insert)];
    });
  };

  const removeSelected = () => {
    setTiles((prev) => prev.filter((t) => !selected.has(t.key)));
    setSelected(new Set());
  };

  const resetOrder = () => {
    setTiles(buildTiles(pdfs));
    setSelected(new Set());
  };

  const exportMerged = async () => {
    setError(null);
    if (!tiles.length) {
      setError("There are no pages in the workspace yet.");
      return;
    }
    try {
      setProgress({ pct: 3, message: "Creating a clean container document…" });
      const refs: PageRef[] = tiles.map((t) => ({ fileId: t.fileId, pageIndex: t.pageIndex, rotation: t.rotation }));
      const bytes = await buildFromPages(
        pdfs.map((f) => ({ id: f.id, bytes: f.bytes })),
        refs,
        (pct, message) => setProgress({ pct: 3 + pct * 0.95, message }),
      );
      const before = pdfs.reduce((n, f) => n + f.size, 0);
      await publish({ tool: "merge", mode: "new", derived: true, name: "merged-packet", bytes, label: `Merged ${tiles.length} pages from ${pdfs.length} document(s)` });
      setResult({ before, after: bytes.byteLength });
      log(
        `Merged ${tiles.length} pages from ${pdfs.length} documents → ${formatBytes(bytes.byteLength)}. Object URL revoked.`,
        "ok",
      );
      setProgress(null);
    } catch (err) {
      setProgress(null);
      setError(err instanceof Error ? err.message : "Merge failed.");
    }
  };

  return (
    <ToolLayout
      tool={TOOL_BY_ID.merge}
      main={
        <div className="card p-4">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-bold text-slate-700">
              Page order · {tiles.length} page{tiles.length === 1 ? "" : "s"} from {pdfs.length} document
              {pdfs.length === 1 ? "" : "s"}
            </h3>
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone="slate">Drag to reorder · click to select</Badge>
              <button className="btn-ghost text-xs" onClick={removeSelected} disabled={!selected.size}>
                <Trash2 className="h-3.5 w-3.5" /> Leave out {selected.size || ""} selected
              </button>
              <button className="btn-ghost text-xs" onClick={() => setSelected(new Set())} disabled={!selected.size}>
                Clear selection
              </button>
              <button className="btn-ghost text-xs" onClick={resetOrder} title="Restore every page in document order">
                <RotateCcw className="h-3.5 w-3.5" /> Reset
              </button>
            </div>
          </div>
          {tiles.length ? (
            <PageGrid
              tiles={tiles}
              fileMap={fileMap}
              selected={selected}
              onMove={move}
              onSelect={toggleSelect}
            />
          ) : (
            <EmptyState icon={<Plus className="h-6 w-6" />} title="Drop claim packets to merge">
              Add two or more PDFs and drag the pages into the order you want them submitted to the payer.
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

          {error ? <Notice tone="error" title="Cannot merge">{error}</Notice> : null}

          <OptionGroup title="Documents" desc="Order here sets the default page order. You can still drag pages above.">
            <ul className="space-y-2">
              {pdfs.map((f) => (
                <li key={f.id} className="flex items-center gap-1.5 rounded-lg border border-slate-200 px-2 py-1.5">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-xs font-semibold text-slate-700">{f.name}</span>
                    <span className="block text-[10px] text-slate-400">
                      {f.pageCount} pages · {formatBytes(f.size)}
                    </span>
                  </span>
                  <button
                    className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-abyss-700"
                    onClick={() => moveFile(f.id, -1)}
                    aria-label="Move up"
                  >
                    <ArrowUp className="h-3.5 w-3.5" />
                  </button>
                  <button
                    className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-abyss-700"
                    onClick={() => moveFile(f.id, 1)}
                    aria-label="Move down"
                  >
                    <ArrowDown className="h-3.5 w-3.5" />
                  </button>
                  <button
                    className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                    onClick={() => removeFile(f.id)}
                    aria-label="Remove"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </li>
              ))}
              {!pdfs.length ? <p className="text-xs text-slate-400">No PDFs loaded yet.</p> : null}
            </ul>
            <label className="btn-ghost w-full cursor-pointer text-xs">
              <Plus className="h-3.5 w-3.5" /> Add PDFs
              <input
                type="file"
                multiple
                accept="application/pdf"
                className="hidden"
                onChange={(e) => {
                  void addFiles(Array.from(e.target.files ?? []));
                  e.target.value = "";
                }}
              />
            </label>
          </OptionGroup>

          <OptionGroup title="Output hygiene">
            <Switch checked label="Fresh container document" hint="A brand-new PDF object graph is written, so no source metadata, XMP or edit history can survive." locked />
            <Switch checked label="Revoke blob URL after download" hint="URL.revokeObjectURL() runs 2 seconds after the download is handed to the browser." locked />
          </OptionGroup>

          {result ? (
            <div className="card p-4">
              <div className="grid grid-cols-2 gap-2">
                <Stat label="Inputs" value={formatBytes(result.before)} />
                <Stat label="Output" value={formatBytes(result.after)} tone="teal" />
              </div>
            </div>
          ) : null}

          <ActionBar note="Merge runs entirely inside this tab's RAM using pdf-lib. Nothing is uploaded.">
            <button className="btn-primary flex-1" onClick={() => void exportMerged()} disabled={!tiles.length}>
              <Download className="h-4 w-4" /> Export merged PDF
            </button>
          </ActionBar>
        </div>
      }
    />
  );
}

// ─────────────────────────────────────────────────────────── Organize ────────

export function OrganizeTool() {
  const { files, setProgress, progress, log } = useSession();
  const pdfs = pdfFilesOf(files);
  const [sourceId, setSourceId] = useState<string>("");
  const [tiles, setTiles] = useState<PageTileData[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const toggleSelect = toggler(setSelected);

  const source = pdfs.find((f) => f.id === sourceId) ?? pdfs[0];

  useEffect(() => {
    setSelected(new Set());
    if (!source) {
      setTiles([]);
      return;
    }
    setTiles(buildTiles([source]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source?.id, source?.rev, source?.pageCount]);

  const fileMap = useMemo(() => fileMapOf(source ? [source] : []), [source]);

  const move = useCallback((from: number, to: number) => {
    setTiles((prev) => {
      const next = [...prev];
      const [item] = next.splice(from, 1);
      next.splice(to, 0, item);
      return next;
    });
  }, []);

  const rotate = (key: string) =>
    setTiles((prev) => prev.map((t) => (t.key === key ? { ...t, rotation: (t.rotation + 90) % 360 } : t)));
  const duplicate = (key: string) =>
    setTiles((prev) => {
      const i = prev.findIndex((t) => t.key === key);
      if (i < 0) return prev;
      const copy = { ...prev[i], key: `${prev[i].key}:c${Math.random().toString(36).slice(2, 6)}` };
      const next = [...prev];
      next.splice(i + 1, 0, copy);
      return next;
    });
  const remove = (key: string) => {
    setTiles((prev) => prev.filter((t) => t.key !== key));
    setSelected((prev) => {
      if (!prev.has(key)) return prev;
      const next = new Set(prev);
      next.delete(key);
      return next;
    });
  };

  // Bulk actions. Rotate applies to the selection, or to every page when nothing is selected.
  const rotateSelected = (deg: 90 | 180 | 270) =>
    setTiles((prev) =>
      prev.map((t) => (!selected.size || selected.has(t.key) ? { ...t, rotation: (t.rotation + deg) % 360 } : t)),
    );
  const deleteSelected = () => {
    setTiles((prev) => prev.filter((t) => !selected.has(t.key)));
    setSelected(new Set());
  };
  const keepSelected = () => {
    setTiles((prev) => prev.filter((t) => selected.has(t.key)));
    setSelected(new Set());
  };
  const reverse = () => setTiles((prev) => [...prev].reverse());
  const selectAll = () => setSelected(new Set(tiles.map((t) => t.key)));
  const resetAll = () => {
    if (source) setTiles(buildTiles([source]));
    setSelected(new Set());
  };
  const changed =
    !!source && (tiles.length !== source.pageCount || tiles.some((t, i) => t.pageIndex !== i || t.rotation !== 0));

  const exportOrganized = async () => {
    if (!source) return;
    setError(null);
    try {
      setProgress({ pct: 3, message: "Rebuilding the page tree…" });
      const refs: PageRef[] = tiles.map((t) => ({
        fileId: source.id,
        pageIndex: t.pageIndex,
        rotation: t.rotation,
      }));
      const bytes = await buildFromPages(
        [{ id: source.id, bytes: source.bytes }],
        refs,
        (pct, message) => setProgress({ pct: 3 + pct * 0.95, message }),
      );
      await publish({ tool: "organize", sourceId: source.id, bytes, label: `Reordered / rotated pages — ${tiles.length} page(s) in output` });
      log(
        `Organized ${source.name}: ${tiles.length} pages exported (original had ${source.pageCount}), rotations applied.`,
        "ok",
      );
      setProgress(null);
    } catch (err) {
      setProgress(null);
      setError(err instanceof Error ? err.message : "Organize failed.");
    }
  };

  return (
    <ToolLayout
      tool={TOOL_BY_ID.organize}
      main={
        <div className="card p-4">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-bold text-slate-700">
              {tiles.length} page{tiles.length === 1 ? "" : "s"} in output order
            </h3>
            <Badge tone="slate">Drag · rotate · duplicate · delete</Badge>
          </div>
          {tiles.length ? (
            <PageGrid
              tiles={tiles}
              fileMap={fileMap}
              selected={selected}
              onMove={move}
              onRotate={rotate}
              onDuplicate={duplicate}
              onDelete={remove}
              onSelect={toggleSelect}
            />
          ) : (
            <EmptyState icon={<LayoutGridIcon />} title="No pages to organize">
              Load a PDF and its pages appear here as a visual grid you can rearrange before export.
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
          {error ? <Notice tone="error" title="Cannot organize">{error}</Notice> : null}

          <OptionGroup title="Source">
            <Select
              value={source?.id ?? ""}
              onChange={setSourceId}
              options={pdfs.map((f) => ({ value: f.id, label: `${f.name} · ${f.pageCount}p` }))}
            />
            <Switch
              checked
              label="Preserve manual rotations"
              hint="The rotation chosen here is added to the page's existing /Rotate value on the copied page object."
              locked
            />
          </OptionGroup>

          <OptionGroup
            title="Bulk actions"
            desc={
              selected.size
                ? `${selected.size} page${selected.size === 1 ? "" : "s"} selected. Click a selected page again to deselect it.`
                : "Click pages to select them. With nothing selected, rotation applies to every page."
            }
          >
            <div className="grid grid-cols-3 gap-1.5">
              <button className="btn-ghost px-2 py-1.5 text-xs" disabled={!tiles.length} onClick={() => rotateSelected(90)}>
                <RotateCw className="h-3.5 w-3.5" /> 90°
              </button>
              <button className="btn-ghost px-2 py-1.5 text-xs" disabled={!tiles.length} onClick={() => rotateSelected(180)}>
                <RotateCw className="h-3.5 w-3.5" /> 180°
              </button>
              <button className="btn-ghost px-2 py-1.5 text-xs" disabled={!tiles.length} onClick={() => rotateSelected(270)}>
                <RotateCcw className="h-3.5 w-3.5" /> 270°
              </button>
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              <button className="btn-ghost px-2 py-1.5 text-xs hover:text-rose-600" disabled={!selected.size} onClick={deleteSelected}>
                <Trash2 className="h-3.5 w-3.5" /> Delete selected
              </button>
              <button className="btn-ghost px-2 py-1.5 text-xs" disabled={!selected.size} onClick={keepSelected}>
                Keep only selected
              </button>
              <button className="btn-ghost px-2 py-1.5 text-xs" disabled={tiles.length < 2} onClick={reverse}>
                <ArrowDownUp className="h-3.5 w-3.5" /> Reverse order
              </button>
              <button
                className="btn-ghost px-2 py-1.5 text-xs"
                disabled={!tiles.length}
                onClick={() => (selected.size === tiles.length ? setSelected(new Set()) : selectAll())}
              >
                <CheckSquare className="h-3.5 w-3.5" /> {selected.size === tiles.length && tiles.length ? "Select none" : "Select all"}
              </button>
            </div>
            <button className="btn-ghost w-full px-2 py-1.5 text-xs" disabled={!changed} onClick={resetAll}>
              <RotateCcw className="h-3.5 w-3.5" /> Reset to the original page order
            </button>
          </OptionGroup>

          <ActionBar note="Duplicated and rotated pages are emitted as fresh objects — the source buffer is never mutated.">
            <button className="btn-primary flex-1" disabled={!tiles.length || !changed} title={changed ? undefined : "Nothing has changed yet"} onClick={() => void exportOrganized()}>
              <Download className="h-4 w-4" /> Export organized PDF
            </button>
          </ActionBar>
        </div>
      }
    />
  );
}

function LayoutGridIcon() {
  return <LayoutGrid className="h-6 w-6" />;
}

// ─────────────────────────────────────────────────────────── Split ───────────

export function SplitTool() {
  const { files, setProgress, progress, log } = useSession();
  const pdfs = pdfFilesOf(files);
  const [sourceId, setSourceId] = useState("");
  const [mode, setMode] = useState<SplitMode>("ranges");
  const [rangeText, setRangeText] = useState("1-3, 5, 8-10");
  const [everyN, setEveryN] = useState(1);
  const [asZip, setAsZip] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const toggleSelect = toggler(setSelected);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ count: number; size: number } | null>(null);

  const source = pdfs.find((f) => f.id === sourceId) ?? pdfs[0];
  useEffect(() => {
    setSelected(new Set());
    setDone(null);
  }, [source?.id, source?.rev]);
  const tiles = useMemo(
    () => (source ? buildTiles([source]).map((t) => ({ ...t, label: `p${t.pageIndex + 1}` })) : []),
    [source?.id, source?.rev, source?.pageCount],
  );
  const fileMap = useMemo(() => fileMapOf(source ? [source] : []), [source]);

  const groups = useMemo(() => {
    if (!source) return [] as number[][];
    if (mode === "ranges") return parseRanges(rangeText, source.pageCount);
    if (mode === "selected") {
      const picked = tiles.filter((t) => selected.has(t.key)).map((t) => t.pageIndex);
      return picked.length ? [picked] : [];
    }
    return [];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, rangeText, selected, source?.id, source?.pageCount]);

  const run = async () => {
    if (!source) return;
    setError(null);
    setDone(null);
    try {
      const out = await splitDocument(
        source.bytes,
        mode,
        { ranges: groups, everyN, selected: tiles.filter((t) => selected.has(t.key)).map((t) => t.pageIndex) },
        (pct, message) => setProgress({ pct, message }),
      );
      setProgress(null);
      if (out.length === 1 && !asZip) {
        await publish({ tool: "split", mode: "branch", sourceId: source.id, bytes: out[0].bytes, label: `Extracted pages (${mode}) into a separate PDF` });
        setDone({ count: 1, size: out[0].bytes.byteLength });
        log(`Extracted ${out[0].bytes.byteLength} bytes to a single PDF. Object URL revoked after download.`, "ok");
      } else {
        const size = await deliverZip(`${source.name.replace(/\.pdf$/i, "")}-split.zip`, out.map((o) => ({ name: o.name, bytes: o.bytes })));
        setDone({ count: out.length, size });
        await publish({ tool: "split", mode: "event", sourceId: source.id, label: `Split into ${out.length} documents (ZIP export)` });
        log(`Split into ${out.length} documents inside an in-memory ZIP (${formatBytes(size)}). Object URL revoked.`, "ok");
      }
    } catch (err) {
      setProgress(null);
      setError(err instanceof Error ? err.message : "Split failed.");
    }
  };

  return (
    <ToolLayout
      tool={TOOL_BY_ID.split}
      main={
        <div className="card p-4">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-bold text-slate-700">
              {mode === "selected"
                ? `Tick the pages to extract · ${selected.size} selected`
                : `${source?.name ?? "No document"} · ${source?.pageCount ?? 0} pages`}
            </h3>
            <Badge tone="slate">
              {mode === "ranges"
                ? `${groups.length} group${groups.length === 1 ? "" : "s"}`
                : mode === "everyN"
                  ? `Chunk size ${everyN}`
                  : "Manual selection"}
            </Badge>
          </div>
          {source ? (
            <PageGrid
              tiles={tiles}
              fileMap={fileMap}
              selected={selected}
              onSelect={toggleSelect}
            />
          ) : (
            <EmptyState icon={<Scissors className="h-6 w-6" />} title="Nothing to split">
              Load a PDF, then choose ranges, a chunk size, or tick the pages you need.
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
          {error ? <Notice tone="error" title="Cannot split">{error}</Notice> : null}
          {done ? (
            <Notice tone="ok" title="Ready">
              {done.count} document{done.count === 1 ? "" : "s"} · {formatBytes(done.size)} delivered.
            </Notice>
          ) : null}

          <OptionGroup title="Source document">
            <Select
              value={source?.id ?? ""}
              onChange={setSourceId}
              options={pdfs.map((f) => ({ value: f.id, label: `${f.name} · ${f.pageCount}p` }))}
            />
          </OptionGroup>

          <OptionGroup title="Split mode">
            <Select
              value={mode}
              onChange={(v) => setMode(v as SplitMode)}
              options={[
                { value: "ranges", label: "By page ranges (1-3, 5, 8-10)" },
                { value: "everyN", label: "Every N pages" },
                { value: "selected", label: "Manually selected pages" },
              ]}
            />
            {mode === "ranges" ? (
              <input
                className="input font-mono"
                value={rangeText}
                onChange={(e) => setRangeText(e.target.value)}
                placeholder="1-3, 5, 8-10"
              />
            ) : null}
            {mode === "everyN" ? (
              <label className="flex items-center justify-between gap-3">
                <span className="text-xs font-semibold text-slate-500 uppercase">Pages per file</span>
                <input
                  type="number"
                  min={1}
                  max={Math.max(1, source?.pageCount ?? 1)}
                  className="input w-24"
                  value={everyN}
                  onChange={(e) => setEveryN(Math.max(1, Number(e.target.value)))}
                />
              </label>
            ) : null}
            <Switch
              checked={asZip}
              onChange={setAsZip}
              label="Pack every output into a ZIP"
              hint="Built with JSZip in memory — the archive never touches disk until you save it."
            />
          </OptionGroup>

          {mode === "ranges" && groups.length ? (
            <div className="card p-4">
              <div className="mb-2 text-[11px] font-bold tracking-widest text-slate-400 uppercase">Resolved groups</div>
              <ul className="space-y-1 text-xs text-slate-600">
                {groups.map((g, i) => (
                  <li key={i} className="font-mono">
                    #{i + 1} · pages {g.map((p) => p + 1).join(", ")}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          <ActionBar note="Range parsing is clamped to the document, so an out-of-range value cannot silently drop pages.">
            <button
              className="btn-primary flex-1"
              disabled={!source || (mode === "ranges" && !groups.length) || (mode === "selected" && !selected.size)}
              onClick={() => void run()}
            >
              <Package className="h-4 w-4" /> Split & export
            </button>
          </ActionBar>
        </div>
      }
    />
  );
}
