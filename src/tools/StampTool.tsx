import { useState } from "react";
import { Download, Stamp } from "lucide-react";
import { useSession } from "../state/session";
import { TOOL_BY_ID } from "./registry";
import { ActionBar, OptionGroup, ToolLayout } from "../components/ToolLayout";
import { EmptyState, Notice, Progress, Range, Select, Stat, Switch } from "../components/primitives";
import { pageLabel, stampDocument } from "../lib/pdfTools";
import { publish } from "../lib/publisher";
import { formatBytes } from "../lib/format";

export function StampTool() {
  const { files, setProgress, progress, log } = useSession();
  const pdfs = files.filter((f) => f.kind === "pdf");
  const [sourceId, setSourceId] = useState("");
  const source = pdfs.find((f) => f.id === sourceId) ?? pdfs[0];

  const [wmText, setWmText] = useState("CONFIDENTIAL");
  const [wmOn, setWmOn] = useState(true);
  const [wmOpacity, setWmOpacity] = useState(14);
  const [wmSize, setWmSize] = useState(54);
  const [wmAngle, setWmAngle] = useState(45);
  const [wmDiagonal, setWmDiagonal] = useState(true);
  const [wmColor, setWmColor] = useState("#0b4a53");

  const [pnOn, setPnOn] = useState(true);
  const [pnPos, setPnPos] = useState<"bottom-center" | "bottom-right" | "bottom-left" | "top-right">("bottom-center");
  const [pnFormat, setPnFormat] = useState("Page {n} of {total}");
  const [pnStart, setPnStart] = useState(1);
  const [pnSize, setPnSize] = useState(9);

  const [headerOn, setHeaderOn] = useState(false);
  const [headerText, setHeaderText] = useState("CLEARPACKET · INTERNAL WORKING COPY");
  const [footerOn, setFooterOn] = useState(false);
  const [footerText, setFooterText] = useState("Processed locally — never transmitted");

  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const hexToRgbArr = (hex: string): [number, number, number] => {
    const c = hex.replace("#", "");
    return [
      parseInt(c.slice(0, 2), 16) / 255,
      parseInt(c.slice(2, 4), 16) / 255,
      parseInt(c.slice(4, 6), 16) / 255,
    ];
  };

  const anything = Boolean((wmOn && wmText.trim()) || (pnOn && pnFormat.trim()) || (headerOn && headerText.trim()) || (footerOn && footerText.trim()));

  const run = async () => {
    if (!source) return;
    setError(null);
    setDone(null);
    if (!anything) {
      setError("Switch on at least one stamp (watermark, page numbers, header or footer) first.");
      return;
    }
    try {
      setProgress({ pct: 8, message: "Stamping pages…" });
      const bytes = await stampDocument(source.bytes, {
        watermark: wmOn && wmText.trim()
          ? {
              text: wmText,
              opacity: wmOpacity / 100,
              size: wmSize,
              angle: wmAngle,
              color: hexToRgbArr(wmColor),
              diagonal: wmDiagonal,
            }
          : undefined,
        pageNumbers: pnOn && pnFormat.trim()
          ? { position: pnPos, startAt: pnStart, size: pnSize, format: pnFormat }
          : undefined,
        headerText: headerOn ? headerText : "",
        footerText: footerOn ? footerText : "",
        headerSize: 8,
      });
      setProgress(null);
      await publish({ tool: "stamp", sourceId: source.id, bytes, label: `Stamped: ${[wmOn && "watermark", pnOn && "page numbers", headerOn && "header", footerOn && "footer"].filter(Boolean).join(", ") || "no marks"}` });
      setDone(`${formatBytes(bytes.byteLength)} · stamps written as PDF text operators.`);
      log(`Stamped ${source.name}: ${[wmOn && "watermark", pnOn && "page numbers", headerOn && "header", footerOn && "footer"].filter(Boolean).join(", ")}.`, "ok");
    } catch (err) {
      setProgress(null);
      setError(err instanceof Error ? err.message : "Stamping failed.");
    }
  };

  return (
    <ToolLayout
      tool={TOOL_BY_ID.stamp}
      main={
        <div className="space-y-4">
          {!source ? (
            <EmptyState icon={<Stamp className="h-6 w-6" />} title="No PDF loaded">
              Stamps are written into a PDF. Load one above — images and documents can be turned into a PDF with the
              Convert tool first.
            </EmptyState>
          ) : null}
          <div className="card overflow-hidden">
            <div className="relative flex min-h-[320px] items-center justify-center bg-abyss-50 p-8">
              <div className="relative w-full max-w-sm rounded-lg bg-white p-6 shadow-lg ring-1 ring-slate-200">
                <div className="space-y-2">
                  {[100, 92, 96, 78, 88, 60].map((w, i) => (
                    <div key={i} className="h-2 rounded bg-slate-200" style={{ width: `${w}%` }} />
                  ))}
                </div>
                <div className="mt-6 space-y-2">
                  {[86, 94, 70].map((w, i) => (
                    <div key={i} className="h-2 rounded bg-slate-100" style={{ width: `${w}%` }} />
                  ))}
                </div>
                {wmOn && wmText ? (
                  <div
                    className="pointer-events-none absolute inset-0 flex items-center justify-center overflow-hidden"
                    aria-hidden
                  >
                    <span
                      className="font-extrabold whitespace-nowrap"
                      style={{
                        color: wmColor,
                        opacity: wmOpacity / 100,
                        fontSize: `${wmSize / 2}px`,
                        transform: wmDiagonal ? `rotate(-${wmAngle}deg)` : "none",
                      }}
                    >
                      {wmText}
                    </span>
                  </div>
                ) : null}
                {headerOn ? (
                  <div className="pointer-events-none absolute top-2 right-3 text-[7px] font-semibold text-slate-400">
                    {headerText}
                  </div>
                ) : null}
                {footerOn ? (
                  <div className="pointer-events-none absolute bottom-2 left-3 text-[7px] font-semibold text-slate-400">
                    {footerText}
                  </div>
                ) : null}
                {pnOn ? (
                  <div
                    className="pointer-events-none absolute bottom-2 text-[8px] font-semibold text-slate-500"
                    style={{
                      left: pnPos.endsWith("center") || pnPos === "bottom-left" ? pnPos === "bottom-left" ? "12px" : "50%" : undefined,
                      right: pnPos.endsWith("right") ? "12px" : undefined,
                      bottom: pnPos.startsWith("top") ? undefined : "8px",
                      top: pnPos.startsWith("top") ? "8px" : undefined,
                      transform: pnPos === "bottom-center" ? "translateX(-50%)" : undefined,
                    }}
                  >
                    {pageLabel(pnFormat, pnStart, pnStart + (source?.pageCount ?? 12) - 1)}
                  </div>
                ) : null}
              </div>
            </div>
          </div>

          <div className="card p-4">
            <h3 className="mb-2 text-sm font-bold text-slate-700">What gets written</h3>
            <div className="grid gap-2 sm:grid-cols-3">
              <Stat label="Watermark" value={wmOn && wmText ? wmText : "off"} />
              <Stat label="Page numbers" value={pnOn ? pnFormat : "off"} />
              <Stat
                label="Header / footer"
                value={`${headerOn ? "header" : "—"} / ${footerOn ? "footer" : "—"}`}
              />
            </div>
          </div>

          {error ? <Notice tone="error">{error}</Notice> : null}
          {done ? <Notice tone="ok" title="Stamped">{done}</Notice> : null}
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
            <Select
              value={source?.id ?? ""}
              onChange={setSourceId}
              options={pdfs.map((f) => ({ value: f.id, label: `${f.name} · ${f.pageCount}p` }))}
            />
          </OptionGroup>

          <OptionGroup title="Watermark">
            <Switch checked={wmOn} onChange={setWmOn} label="Apply watermark" />
            <input className="input" value={wmText} onChange={(e) => setWmText(e.target.value)} placeholder="COPY · CONFIDENTIAL" />
            <div className="flex gap-1.5">
              {["COPY", "CONFIDENTIAL", "PHI", "DRAFT", "PAID"].map((t) => (
                <button key={t} onClick={() => setWmText(t)} className="btn-ghost px-2 py-1 text-[10px]">
                  {t}
                </button>
              ))}
            </div>
            <div>
              <div className="field-label">Opacity — {wmOpacity}%</div>
              <Range value={wmOpacity} onChange={setWmOpacity} min={4} max={60} />
            </div>
            <div>
              <div className="field-label">Size — {wmSize} pt</div>
              <Range value={wmSize} onChange={setWmSize} min={16} max={110} />
            </div>
            <Switch checked={wmDiagonal} onChange={setWmDiagonal} label="Diagonal" hint={wmDiagonal ? `Rotated ${wmAngle}° counter-clockwise` : "Horizontal, left aligned"} />
            {wmDiagonal ? (
              <div>
                <div className="field-label">Angle — {wmAngle}°</div>
                <Range value={wmAngle} onChange={setWmAngle} min={0} max={90} />
              </div>
            ) : null}
            <div className="flex gap-1.5">
              {["#0b4a53", "#94a3b8", "#b91c1c", "#000000"].map((c) => (
                <button
                  key={c}
                  aria-label={c}
                  onClick={() => setWmColor(c)}
                  className={`h-6 w-6 rounded-full border-2 ${wmColor === c ? "border-abyss-800" : "border-white"}`}
                  style={{ background: c, boxShadow: "0 0 0 1px rgba(0,0,0,.12)" }}
                />
              ))}
            </div>
          </OptionGroup>

          <OptionGroup title="Page numbers">
            <Switch checked={pnOn} onChange={setPnOn} label="Add page numbers" />
            <Select
              value={pnPos}
              onChange={(v) => setPnPos(v as typeof pnPos)}
              options={[
                { value: "bottom-center", label: "Bottom centre" },
                { value: "bottom-right", label: "Bottom right" },
                { value: "bottom-left", label: "Bottom left" },
                { value: "top-right", label: "Top right" },
              ]}
            />
            <input className="input font-mono" value={pnFormat} onChange={(e) => setPnFormat(e.target.value)} />
            <p className="text-[11px] text-slate-400">
              Use <span className="font-mono">{"{n}"}</span> for the page and <span className="font-mono">{"{total}"}</span> for the count.
            </p>
            <div className="flex gap-3">
              <label className="flex-1">
                <span className="field-label">Start at</span>
                <input type="number" min={1} className="input" value={pnStart} onChange={(e) => setPnStart(Math.max(1, Math.floor(Number(e.target.value)) || 1))} />
              </label>
              <label className="flex-1">
                <span className="field-label">Size</span>
                <input type="number" min={6} max={20} className="input" value={pnSize} onChange={(e) => setPnSize(Math.min(20, Math.max(6, Number(e.target.value) || 9)))} />
              </label>
            </div>
          </OptionGroup>

          <OptionGroup title="Header & footer">
            <Switch checked={headerOn} onChange={setHeaderOn} label="Header text" />
            {headerOn ? <input className="input" value={headerText} onChange={(e) => setHeaderText(e.target.value)} /> : null}
            <Switch checked={footerOn} onChange={setFooterOn} label="Footer text" />
            {footerOn ? <input className="input" value={footerText} onChange={(e) => setFooterText(e.target.value)} /> : null}
          </OptionGroup>

          <ActionBar note="Stamps are real PDF text operators, so they stay crisp at any zoom and print correctly.">
            <button
              className="btn-primary flex-1"
              disabled={!source || !anything}
              title={anything ? undefined : "Switch on at least one stamp"}
              onClick={() => void run()}
            >
              <Download className="h-4 w-4" /> Stamp & download
            </button>
          </ActionBar>
        </div>
      }
    />
  );
}
