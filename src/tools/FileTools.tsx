import { useMemo, useState } from "react";
import { Download, FileImage, FileText, Gauge, RefreshCcw } from "lucide-react";
import { useSession } from "../state/session";
import { TOOL_BY_ID } from "./registry";
import { ActionBar, OptionGroup, ToolLayout } from "../components/ToolLayout";
import { EmptyState, Notice, Progress, Range, Select, Stat, Switch } from "../components/primitives";
import {
  COMPRESSION_PRESETS,
  compressPdf,
  imagesToPdf,
  pdfToImages,
  textToPdf,
  type ImageFit,
} from "../lib/pdfTools";
import { deliver, deliverZip } from "../lib/deliver";
import { publish } from "../lib/publisher";
import { formatBytes, percentDelta } from "../lib/format";
import { csvToBlocks, docxToBlocks, textToBlocks } from "../lib/office";

// ─────────────────────────────────────────────────────────── Compress ────────

export function CompressTool() {
  const { files, setProgress, progress, log } = useSession();
  const pdfs = files.filter((f) => f.kind === "pdf");
  const [sourceId, setSourceId] = useState("");
  const [presetId, setPresetId] = useState("balanced");
  const [greyscale, setGreyscale] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ before: number; after: number; method: string } | null>(null);

  const source = pdfs.find((f) => f.id === sourceId) ?? pdfs[0];
  const preset = COMPRESSION_PRESETS.find((p) => p.id === presetId)!;

  const estimate = useMemo(() => {
    if (!source) return null;
    const density = source.bytes.byteLength / Math.max(1, source.pageCount);
    const factor = preset.dpi / 150;
    const guess = density * 0.34 * factor * source.pageCount + 4096;
    return Math.max(2048, Math.min(guess, source.bytes.byteLength * 1.6));
  }, [source, preset]);

  const run = async () => {
    if (!source) return;
    setError(null);
    setResult(null);
    try {
      const out = await compressPdf(
        source.bytes,
        { ...preset, greyscale },
        (pct, message) => setProgress({ pct, message }),
      );
      setProgress(null);
      if (out.method === "none") {
        setError(
          "This document is already as small as the browser can make it without quality loss. Nothing was changed.",
        );
        return;
      }
      setResult({ before: out.before, after: out.after, method: out.method });
      await publish({ tool: "compress", sourceId: source.id, bytes: out.bytes, label: `Compressed ${formatBytes(out.before)} → ${formatBytes(out.after)} · ${preset.label}` });
      log(
        `Compressed ${source.name}: ${formatBytes(out.before)} → ${formatBytes(out.after)} (${percentDelta(out.before, out.after)}) via ${out.method === "raster" ? `${preset.dpi} DPI rasterisation` : "lossless object streams"}.`,
        "ok",
      );
    } catch (err) {
      setProgress(null);
      setError(err instanceof Error ? err.message : "Compression failed.");
    }
  };

  return (
    <ToolLayout
      tool={TOOL_BY_ID.compress}
      main={
        <div className="space-y-4">
          <div className="card p-4">
            <h3 className="mb-3 text-sm font-bold text-slate-700">Quality / DPI presets</h3>
            <div className="grid gap-3 sm:grid-cols-3">
              {COMPRESSION_PRESETS.map((p) => {
                const active = p.id === presetId;
                return (
                  <button
                    key={p.id}
                    onClick={() => setPresetId(p.id)}
                    className={`rounded-xl border p-3 text-left transition ${
                      active
                        ? "border-teal-500 bg-teal-50/60 ring-2 ring-teal-500/25"
                        : "border-slate-200 hover:border-abyss-300 hover:bg-slate-50"
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-sm font-bold text-abyss-900">{p.label}</span>
                      <span className="text-[11px] font-bold tabular-nums text-teal-700">{p.dpi} DPI</span>
                    </div>
                    <p className="mt-1 text-[11px] leading-snug text-slate-500">{p.note}</p>
                    <div className="mt-2 text-[10px] font-semibold tracking-wide text-slate-400 uppercase">
                      JPEG quality {Math.round(p.quality * 100)}%
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="card p-4">
            <h3 className="mb-3 text-sm font-bold text-slate-700">Before / after</h3>
            {result ? (
              <div className="grid gap-2 sm:grid-cols-4">
                <Stat label="Original" value={formatBytes(result.before)} />
                <Stat label="Compressed" value={formatBytes(result.after)} tone="teal" />
                <Stat label="Delta" value={percentDelta(result.before, result.after)} tone="teal" />
                <Stat
                  label="Method"
                  value={<span className="text-xs">{result.method === "raster" ? "Rasterised" : "Lossless"}</span>}
                />
              </div>
            ) : (
              <p className="text-[13px] text-slate-500">
                Run a pass to see the byte-level readout. ClearPacket always keeps whichever result is
                smaller — the lossless rewrite or the rasterised pass — and reports honestly if neither wins.
              </p>
            )}
          </div>

          {estimate ? (
            <div className="card p-4">
              <h3 className="mb-2 text-sm font-bold text-slate-700">Source</h3>
              <div className="grid gap-2 sm:grid-cols-3">
                <Stat label="File" value={<span className="truncate text-xs">{source?.name}</span>} />
                <Stat label="Pages" value={source?.pageCount ?? 0} />
                <Stat label="Size" value={formatBytes(source?.size ?? 0)} />
              </div>
            </div>
          ) : (
            <EmptyState icon={<Gauge className="h-6 w-6" />} title="No PDF loaded">
              Compression renders each page at the chosen DPI and re-embeds it, so pick a document first.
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
          {error ? <Notice tone="warn" title="Heads up">{error}</Notice> : null}

          <OptionGroup title="Source document">
            <Select
              value={source?.id ?? ""}
              onChange={setSourceId}
              options={pdfs.map((f) => ({ value: f.id, label: `${f.name} · ${formatBytes(f.size)}` }))}
            />
          </OptionGroup>

          <OptionGroup title="Raster options" desc="Rasterisation rebuilds pages as images — text under the raster is replaced by pixels, so pair it with the redaction tool if PHI is present.">
            <Switch checked={greyscale} onChange={setGreyscale} label="Convert to greyscale" hint="Cuts JPEG payload on scanned EOBs and faxes by roughly a third." />
            <div>
              <div className="field-label">Estimated output</div>
              <div className="text-sm font-bold tabular-nums text-abyss-800">{formatBytes(Math.round(estimate ?? 0))}</div>
            </div>
          </OptionGroup>

          <OptionGroup title="Versioning">
            <p className="text-[12px] leading-relaxed text-slate-500">
              The compressed file becomes the next version of this document (see Version history) and is also
              downloaded. Earlier versions stay available to restore.
            </p>
          </OptionGroup>

          <ActionBar note="Heavy rasterisation runs in the pdf.js Web Worker, so a 200-page claim packet will not freeze the UI.">
            <button className="btn-primary flex-1" disabled={!source} onClick={() => void run()}>
              <Download className="h-4 w-4" /> Compress & download
            </button>
          </ActionBar>
        </div>
      }
    />
  );
}

// ─────────────────────────────────────────────────────────── Convert ────────

type ConvertMode = "pdfToImage" | "imageToPdf" | "docToPdf";

export function ConvertTool() {
  const { files, setProgress, progress, log } = useSession();
  const pdfs = files.filter((f) => f.kind === "pdf");
  const images = files.filter((f) => f.kind === "image");
  const docs = files.filter((f) => ["docx", "csv", "text"].includes(f.kind));

  const [mode, setMode] = useState<ConvertMode>("pdfToImage");
  const [sourceId, setSourceId] = useState("");

  const [imgFormat, setImgFormat] = useState<"image/jpeg" | "image/png">("image/jpeg");
  const [dpi, setDpi] = useState(150);
  const [quality, setQuality] = useState(85);
  const [asZip, setAsZip] = useState(true);

  const [pageSize, setPageSize] = useState<"auto" | "letter" | "a4">("letter");
  const [orientation, setOrientation] = useState<"auto" | "portrait" | "landscape">("auto");
  const [margin, setMargin] = useState(18);
  const [fit, setFit] = useState<ImageFit>("fit");

  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const list = mode === "pdfToImage" ? pdfs : mode === "imageToPdf" ? images : docs;
  const source = list.find((f) => f.id === sourceId) ?? list[0];

  const run = async () => {
    if (!source) return;
    setError(null);
    setDone(null);
    try {
      if (mode === "pdfToImage") {
        const out = await pdfToImages(
          source.bytes,
          { format: imgFormat, dpi, quality: quality / 100 },
          (pct, message) => setProgress({ pct, message }),
        );
        setProgress(null);
        if (out.length === 1 && !asZip) {
          deliver(`${source.name.replace(/\.pdf$/i, "")}-page1`, out[0].blob, imgFormat, "convert");
          setDone(`1 image · ${formatBytes(out[0].blob.size)}`);
        } else {
          const size = await deliverZip(
            `${source.name.replace(/\.pdf$/i, "")}-${dpi}dpi.zip`,
            out.map((o) => ({ name: o.name, blob: o.blob })),
          );
          setDone(`${out.length} images · ${formatBytes(size)} ZIP`);
        }
        await publish({ tool: "convert", mode: "event", sourceId: source.id, label: `Exported ${out.length} ${imgFormat === "image/png" ? "PNG" : "JPG"} page image(s) at ${dpi} DPI` });
        log(`Converted ${source.name} to ${out.length} ${imgFormat === "image/png" ? "PNG" : "JPG"} file(s) at ${dpi} DPI.`, "ok");
        return;
      }

      if (mode === "imageToPdf") {
        const bytes = await imagesToPdf(
          images.map((f) => ({ name: f.name, bytes: f.bytes, type: f.mime.startsWith("image/") ? f.mime : guessMime(f.name) })),
          { pageSize, orientation, margin, fit },
          (pct, message) => setProgress({ pct, message }),
        );
        setProgress(null);
        await publish({ tool: "convert", mode: "new", name: "images-to-pdf", bytes, label: `Built a PDF from ${images.length} image(s)` });
        setDone(`1 PDF · ${formatBytes(bytes.byteLength)} from ${images.length} image(s)`);
        log(`Embedded ${images.length} image(s) into a new PDF.`, "ok");
        return;
      }

      // docToPdf
      let blocks;
      if (source.kind === "docx") blocks = await docxToBlocks(source.bytes);
      else if (source.kind === "csv") blocks = csvToBlocks(new TextDecoder().decode(source.bytes));
      else blocks = textToBlocks(new TextDecoder().decode(source.bytes));
      const bytes = await textToPdf(blocks, {
        title: source.name,
        mono: source.kind === "csv",
      });
      setProgress(null);
      await publish({ tool: "convert", mode: "new", name: source.name.replace(/\.[a-z0-9]+$/i, ""), bytes, label: `Converted ${source.name} to PDF` });
      setDone(`1 PDF · ${formatBytes(bytes.byteLength)} · ${blocks.length} blocks`);
      log(`Reflowed ${source.name} into a text PDF (${blocks.length} blocks). Formatting is simplified by design.`, "ok");
    } catch (err) {
      setProgress(null);
      setError(err instanceof Error ? err.message : "Conversion failed.");
    }
  };

  return (
    <ToolLayout
      tool={TOOL_BY_ID.convert}
      main={
        <div className="space-y-4">
          <div className="card p-4">
            <h3 className="mb-3 text-sm font-bold text-slate-700">Direction</h3>
            <div className="grid gap-3 sm:grid-cols-3">
              {(
                [
                  { id: "pdfToImage", label: "PDF → JPG / PNG", icon: FileImage, note: "Per page or zipped archive" },
                  { id: "imageToPdf", label: "Images → PDF", icon: FileImage, note: "Margins, orientation, fit" },
                  { id: "docToPdf", label: "DOCX / CSV / TXT → PDF", icon: FileText, note: "Parsed in memory" },
                ] as const
              ).map((c) => {
                const active = c.id === mode;
                const Icon = c.icon;
                return (
                  <button
                    key={c.id}
                    onClick={() => {
                      setMode(c.id);
                      setSourceId("");
                    }}
                    className={`rounded-xl border p-3 text-left transition ${
                      active
                        ? "border-teal-500 bg-teal-50/60 ring-2 ring-teal-500/25"
                        : "border-slate-200 hover:border-abyss-300 hover:bg-slate-50"
                    }`}
                  >
                    <Icon className={`h-5 w-5 ${active ? "text-teal-700" : "text-slate-400"}`} />
                    <div className="mt-2 text-sm font-bold text-abyss-900">{c.label}</div>
                    <p className="text-[11px] text-slate-500">{c.note}</p>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="card p-4">
            <h3 className="mb-2 text-sm font-bold text-slate-700">Available inputs</h3>
            {list.length ? (
              <ul className="divide-y divide-slate-100">
                {list.map((f) => (
                  <li key={f.id} className="flex items-center justify-between gap-3 py-2 text-xs">
                    <span className="min-w-0 flex-1 truncate font-semibold text-slate-700">{f.name}</span>
                    <span className="shrink-0 text-slate-400">
                      {f.kind === "pdf" ? `${f.pageCount} pages · ` : ""}
                      {formatBytes(f.size)}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-[13px] text-slate-500">
                Nothing in this workspace matches the selected direction. Add files with the button on the right.
              </p>
            )}
          </div>

          {error ? <Notice tone="error" title="Conversion failed">{error}</Notice> : null}
          {done ? <Notice tone="ok" title="Delivered">{done}</Notice> : null}
        </div>
      }
      aside={
        <div className="space-y-3">
          {progress ? (
            <div className="card p-4">
              <Progress pct={progress.pct} message={progress.message} />
            </div>
          ) : null}

          <OptionGroup title="Source">
            {mode === "imageToPdf" ? (
              <p className="text-[12px] leading-relaxed text-slate-500">
                {images.length
                  ? `All ${images.length} loaded image${images.length === 1 ? "" : "s"} become one PDF, one page per image, in the order listed.`
                  : "Load JPG, PNG, WebP, GIF or BMP files above."}
              </p>
            ) : (
              <Select
                value={source?.id ?? ""}
                onChange={setSourceId}
                options={list.map((f) => ({ value: f.id, label: f.name }))}
              />
            )}
          </OptionGroup>

          {mode === "pdfToImage" ? (
            <OptionGroup title="Raster settings">
              <Select
                value={imgFormat}
                onChange={(v) => setImgFormat(v as "image/jpeg" | "image/png")}
                options={[
                  { value: "image/jpeg", label: "JPEG (smaller, lossy)" },
                  { value: "image/png", label: "PNG (lossless, larger)" },
                ]}
              />
              <div>
                <div className="field-label">Resolution — {dpi} DPI</div>
                <Range value={dpi} onChange={setDpi} min={72} max={400} step={2} />
              </div>
              {imgFormat === "image/jpeg" ? (
                <div>
                  <div className="field-label">JPEG quality — {quality}%</div>
                  <Range value={quality} onChange={setQuality} min={40} max={100} />
                </div>
              ) : null}
              <Switch checked={asZip} onChange={setAsZip} label="ZIP all pages" />
            </OptionGroup>
          ) : null}

          {mode === "imageToPdf" ? (
            <OptionGroup title="Page layout">
              <Select
                value={pageSize}
                onChange={(v) => setPageSize(v as "auto" | "letter" | "a4")}
                options={[
                  { value: "letter", label: "US Letter (8.5 × 11 in)" },
                  { value: "a4", label: "A4" },
                  { value: "auto", label: "Match image size" },
                ]}
              />
              <Select
                value={orientation}
                onChange={(v) => setOrientation(v as "auto" | "portrait" | "landscape")}
                options={[
                  { value: "auto", label: "Auto orientation" },
                  { value: "portrait", label: "Portrait" },
                  { value: "landscape", label: "Landscape" },
                ]}
              />
              <Select
                value={fit}
                onChange={(v) => setFit(v as ImageFit)}
                options={[
                  { value: "fit", label: "Fit inside margins" },
                  { value: "fill", label: "Fill page (crop)" },
                  { value: "actual", label: "Actual size (72 DPI)" },
                ]}
              />
              <div>
                <div className="field-label">Margin — {margin} pt</div>
                <Range value={margin} onChange={setMargin} min={0} max={72} />
              </div>
            </OptionGroup>
          ) : null}

          {mode === "docToPdf" ? (
            <OptionGroup title="Notes" desc="DOCX paragraphs, CSV rows and plain text are reflowed with Helvetica / Courier into a clean A4/Letter PDF. Complex tables and images are intentionally simplified so no hidden content survives the conversion.">
              <Switch checked locked label="No external fonts or CDNs" hint="Standard PDF fonts are drawn by the engine itself." />
            </OptionGroup>
          ) : null}

          <ActionBar note="Images are decoded through the local Canvas API — no service sees them.">
            <button className="btn-primary flex-1" disabled={!source} onClick={() => void run()}>
              <RefreshCcw className="h-4 w-4" /> Convert
            </button>
          </ActionBar>
        </div>
      }
    />
  );
}

function guessMime(name: string): string {
  const n = name.toLowerCase();
  if (n.endsWith(".png")) return "image/png";
  if (n.endsWith(".webp")) return "image/webp";
  if (n.endsWith(".gif")) return "image/gif";
  if (n.endsWith(".bmp")) return "image/bmp";
  return "image/jpeg";
}
