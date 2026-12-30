import { useState } from "react";
import { Copy, RotateCw, Trash2 } from "lucide-react";
import { PageCanvas } from "./PageCanvas";
import { cn } from "../utils/cn";

export interface PageTileData {
  key: string;
  fileId: string;
  pageIndex: number;
  rotation: number;
  label?: string;
  ghost?: boolean;
}

export interface PageGridFile {
  name: string;
  bytes: Uint8Array;
  docKey: string;
}

export function PageGrid({
  tiles,
  fileMap,
  selected,
  onSelect,
  onMove,
  onRotate,
  onDuplicate,
  onDelete,
  selectable = true,
  columns = "grid-cols-2 sm:grid-cols-3 xl:grid-cols-4",
}: {
  tiles: PageTileData[];
  fileMap: Record<string, PageGridFile>;
  selected: Set<string>;
  onSelect?: (key: string, additive: boolean) => void;
  onMove?: (from: number, to: number) => void;
  onRotate?: (key: string) => void;
  onDuplicate?: (key: string) => void;
  onDelete?: (key: string) => void;
  selectable?: boolean;
  columns?: string;
}) {
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [overIndex, setOverIndex] = useState<number | null>(null);
  // width / height of each rendered page, so quarter-turned thumbnails can be shrunk to fit their tile.
  const [aspects, setAspects] = useState<Record<string, number>>({});
  const noteAspect = (id: string, w: number, h: number) => {
    const a = w / h;
    if (!Number.isFinite(a) || a <= 0) return;
    setAspects((prev) => (Math.abs((prev[id] ?? 0) - a) < 1e-3 ? prev : { ...prev, [id]: a }));
  };

  return (
    <div className={cn("grid gap-3", columns)}>
      {tiles.map((tile, index) => {
        const file = fileMap[tile.fileId];
        const isSelected = selected.has(tile.key);
        const isOver = overIndex === index && dragIndex !== null && dragIndex !== index;
        const pageId = `${file?.docKey ?? tile.fileId}:${tile.pageIndex}`;
        const quarter = (((tile.rotation % 360) + 360) % 360) % 180 === 90;
        const aspect = aspects[pageId] ?? 0.773;
        // A 90°/270° turn swaps the visual width and height; scaling by min(a, 1/a) keeps the
        // rotated page inside the box the unrotated page occupies.
        const fit = quarter ? Math.min(aspect, 1 / aspect) : 1;
        return (
          <div
            key={tile.key}
            draggable={Boolean(onMove)}
            onDragStart={() => setDragIndex(index)}
            onDragEnd={() => {
              setDragIndex(null);
              setOverIndex(null);
            }}
            onDragOver={(e) => {
              if (dragIndex === null) return;
              e.preventDefault();
              setOverIndex(index);
            }}
            onDrop={(e) => {
              e.preventDefault();
              if (onMove && dragIndex !== null && dragIndex !== index) onMove(dragIndex, index);
              setDragIndex(null);
              setOverIndex(null);
            }}
            className={cn(
              "group relative rounded-xl border bg-white p-2 transition-all",
              isSelected
                ? "border-teal-500 ring-2 ring-teal-500/25"
                : "border-slate-200 hover:border-abyss-300 hover:shadow-sm",
              isOver && "border-teal-500 ring-4 ring-teal-400/25",
              dragIndex === index && "opacity-40",
              tile.ghost && "opacity-70",
              onMove && "cursor-grab active:cursor-grabbing",
            )}
          >
            <button
              type="button"
              onClick={(e) => onSelect?.(tile.key, e.metaKey || e.ctrlKey || e.shiftKey)}
              className="block w-full overflow-hidden rounded-md bg-slate-100"
              aria-label={`Page ${index + 1}${tile.label ? ` from ${tile.label}` : ""}`}
            >
              <div
                className="w-full [&>canvas]:rounded-md"
                style={{ transform: `rotate(${tile.rotation}deg) scale(${fit})`, transition: "transform 150ms ease" }}
              >
                {file ? (
                  <PageCanvas
                    docId={file.docKey}
                    bytes={file.bytes}
                    pageIndex={tile.pageIndex}
                    quality={0.5}
                    onMetrics={(m) => noteAspect(pageId, m.width, m.height)}
                  />
                ) : (
                  <div className="flex h-32 items-center justify-center text-xs text-slate-400">unavailable</div>
                )}
              </div>
            </button>

            <div className="mt-1.5 flex items-center justify-between gap-1">
              <span className="min-w-0 truncate text-[11px] font-bold tabular-nums text-slate-500">
                #{index + 1}
              </span>
              <span className="min-w-0 truncate text-[10px] font-medium text-slate-400">{tile.label ?? ""}</span>
              <span className="flex shrink-0 items-center gap-0.5">
                {onRotate ? (
                  <IconBtn onClick={() => onRotate(tile.key)} title="Rotate 90°">
                    <RotateCw className="h-3.5 w-3.5" />
                  </IconBtn>
                ) : null}
                {onDuplicate ? (
                  <IconBtn onClick={() => onDuplicate(tile.key)} title="Duplicate">
                    <Copy className="h-3.5 w-3.5" />
                  </IconBtn>
                ) : null}
                {onDelete ? (
                  <IconBtn onClick={() => onDelete(tile.key)} title="Remove" danger>
                    <Trash2 className="h-3.5 w-3.5" />
                  </IconBtn>
                ) : null}
              </span>
            </div>

            {selectable ? (
              <span
                className={cn(
                  "absolute top-3.5 left-3.5 flex h-5 w-5 items-center justify-center rounded-full border text-[10px] font-bold transition",
                  isSelected
                    ? "border-teal-600 bg-teal-600 text-white"
                    : "border-white/80 bg-slate-900/35 text-transparent group-hover:bg-slate-900/55",
                )}
              >
                ✓
              </span>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

function IconBtn({
  children,
  onClick,
  title,
  danger,
}: {
  children: React.ReactNode;
  onClick: () => void;
  title: string;
  danger?: boolean;
}) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      onClick={onClick}
      className={cn(
        "rounded-md p-1 text-slate-400 transition hover:bg-slate-100",
        danger ? "hover:text-rose-600" : "hover:text-abyss-700",
      )}
    >
      {children}
    </button>
  );
}
