import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { getPdfDoc } from "../lib/pdfjs";
import { cn } from "../utils/cn";

export interface PageMetrics {
  width: number;
  height: number;
}

export function PageCanvas({
  docId,
  bytes,
  pageIndex,
  className,
  maxWidth,
  overlay,
  onMetrics,
  quality = 1.4,
}: {
  docId: string;
  bytes: Uint8Array;
  pageIndex: number;
  className?: string;
  maxWidth?: number;
  overlay?: ReactNode;
  onMetrics?: (m: PageMetrics) => void;
  quality?: number;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const taskRef = useRef<{ cancel: () => void } | null>(null);
  const metricsCb = useRef(onMetrics);
  metricsCb.current = onMetrics;

  const [metrics, setMetrics] = useState<PageMetrics | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [boxWidth, setBoxWidth] = useState(maxWidth ?? 480);

  // Re-render sharper when the box gets wider (responsive thumbnails).
  useLayoutEffect(() => {
    const el = boxRef.current;
    if (!el || maxWidth) return;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width;
      if (w && Math.abs(w - boxWidth) > 12) setBoxWidth(w);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [boxWidth, maxWidth]);

  const renderWidth = Math.round(boxWidth * quality);

  useEffect(() => {
    let cancelled = false;
    setError(null);

    const run = async () => {
      try {
        const doc = await getPdfDoc(docId, bytes);
        const page = await doc.getPage(pageIndex + 1);
        if (cancelled) return;
        const base = page.getViewport({ scale: 1 });
        const m = { width: base.width, height: base.height };
        setMetrics(m);
        metricsCb.current?.(m);

        const canvas = canvasRef.current;
        if (!canvas) return;
        const targetWidth = Math.min(Math.round(boxWidth), 2600);
        const scale = (targetWidth / base.width) * quality;
        const viewport = page.getViewport({ scale });
        canvas.width = Math.max(1, Math.floor(viewport.width));
        canvas.height = Math.max(1, Math.floor(viewport.height));
        const ctx = canvas.getContext("2d", { alpha: false })!;
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, canvas.width, canvas.height);

        taskRef.current?.cancel();
        const task = page.render({ canvasContext: ctx, viewport, intent: "display" } as never);
        taskRef.current = task;
        await task.promise;
      } catch (err) {
        const name = (err as { name?: string })?.name;
        if (cancelled || name === "RenderingCancelledException") return;
        setError(err instanceof Error ? err.message : "Could not render this page.");
      }
    };
    void run();

    return () => {
      cancelled = true;
      taskRef.current?.cancel();
      taskRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docId, bytes, pageIndex, renderWidth]);

  return (
    <div ref={boxRef} className={cn("relative w-full", className)}>
      <canvas
        ref={canvasRef}
        className="block w-full rounded-[3px] bg-white shadow-[0_0_0_1px_rgba(16,41,46,0.08)]"
        style={{ aspectRatio: metrics ? `${metrics.width} / ${metrics.height}` : "0.77" }}
      />
      {overlay}
      {error ? (
        <div className="absolute inset-0 flex items-center justify-center bg-rose-50 px-3 text-center text-[11px] font-semibold text-rose-700">
          {error}
        </div>
      ) : null}
    </div>
  );
}
