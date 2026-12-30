import { getPdfDoc } from "./pdfjs";
import { PHI_PATTERNS, type PhiKind } from "./phiScan";

/**
 * Text item with its bounding box on the page AS DISPLAYED (rotation and crop box applied,
 * origin top-left, y down, PDF points). This is the same space the page canvas, the annotation
 * editor and the redaction burner use, so a box found here can be fed straight into them.
 */
export interface TextBox {
  str: string;
  x: number; // left edge
  y: number; // top edge
  w: number;
  h: number;
  /**
   * true when the text runs left-to-right on the displayed page. Only then can a sub-string
   * be located by interpolating along x; otherwise the whole item is boxed (over-redaction
   * is the safe failure mode).
   */
  horizontal: boolean;
}

export interface PageTextLayout {
  page: number; // 0-based
  width: number;
  height: number;
  rotated: boolean;
  items: TextBox[];
}

export interface Region {
  pageIndex: number;
  rect: { x: number; y: number; w: number; h: number };
  kind: string;
  value: string;
  /** The match was on non-horizontal text, so the whole text item was boxed. */
  whole?: boolean;
}

/** Fraction of the font height that glyph descenders (g, j, p, y, commas) reach below the baseline. */
const DESCENT = 0.28;

interface Viewportish {
  width: number;
  height: number;
  convertToViewportPoint: (x: number, y: number) => number[];
}

/** Map one pdf.js text item to a box in display space. Exported for tests. */
export function itemBox(
  raw: { str: string; transform: number[]; width?: number; height?: number },
  viewport: Viewportish,
): TextBox | null {
  const [a, b, c, d, e, f] = raw.transform;
  const fontSize = Math.hypot(c, d) || Math.hypot(a, b) || 10;
  const h = Math.abs(raw.height ?? 0) || fontSize;
  // Some producers report a zero width; estimate it rather than producing an invisible box.
  const w = Math.abs(raw.width ?? 0) || raw.str.length * h * 0.55;

  const len = Math.hypot(a, b) || 1;
  const dir = [a / len, b / len];
  // "Up" is perpendicular to the text direction (counter-clockwise), which handles skewed text too.
  // A mirrored text matrix (negative determinant) draws glyphs on the other side of the baseline.
  const up = a * d - b * c < 0 ? [dir[1], -dir[0]] : [-dir[1], dir[0]];

  const pts = [
    [e - up[0] * h * DESCENT, f - up[1] * h * DESCENT],
    [e - up[0] * h * DESCENT + dir[0] * w, f - up[1] * h * DESCENT + dir[1] * w],
    [e + up[0] * h, f + up[1] * h],
    [e + up[0] * h + dir[0] * w, f + up[1] * h + dir[1] * w],
  ].map(([x, y]) => viewport.convertToViewportPoint(x, y));
  if (pts.some(([x, y]) => !Number.isFinite(x) || !Number.isFinite(y))) return null;

  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  const x0 = Math.min(...xs);
  const y0 = Math.min(...ys);

  // Direction of the text on screen: left-to-right and (nearly) level counts as horizontal.
  const [ox, oy] = viewport.convertToViewportPoint(e, f);
  const [tx, ty] = viewport.convertToViewportPoint(e + dir[0] * 10, f + dir[1] * 10);
  const dx = tx - ox;
  const dy = ty - oy;
  const horizontal = dx > 0 && Math.abs(dy) <= dx * 0.08;

  return { str: raw.str, x: x0, y: y0, w: Math.max(...xs) - x0, h: Math.max(...ys) - y0, horizontal };
}

/** Pull every text item with its bounding box on the displayed page. */
export async function extractTextLayout(
  bytes: Uint8Array,
  onProgress?: (pct: number, msg: string) => void,
): Promise<PageTextLayout[]> {
  const doc = await getPdfDoc("layout", bytes);
  const out: PageTextLayout[] = [];

  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const viewport = page.getViewport({ scale: 1 });
    const content = await page.getTextContent();
    const items: TextBox[] = [];

    for (const raw of content.items as { str?: unknown; transform?: number[]; width?: number; height?: number }[]) {
      if (typeof raw.str !== "string" || !raw.str.trim() || !Array.isArray(raw.transform)) continue;
      const box = itemBox({ str: raw.str, transform: raw.transform, width: raw.width, height: raw.height }, viewport);
      if (box) items.push(box);
    }

    out.push({
      page: i - 1,
      width: viewport.width,
      height: viewport.height,
      rotated: page.rotate % 360 !== 0,
      items,
    });
    onProgress?.((i / doc.numPages) * 100, `Reading text layer on page ${i} of ${doc.numPages}`);
  }

  return out;
}

interface Line {
  pageIndex: number;
  text: string;
  segments: { start: number; box: TextBox }[];
}

/**
 * Join horizontal items that sit on the same visual line. A space is inserted only where there
 * is a visible gap, so an identifier split across items ("123-45-" + "6789") still matches.
 * Non-horizontal items are kept as single-item lines.
 */
export function groupLines(layout: PageTextLayout[]): Line[] {
  const lines: Line[] = [];
  for (const page of layout) {
    const level = page.items.filter((b) => b.horizontal).sort((p, q) => p.y + p.h / 2 - (q.y + q.h / 2));
    const clusters: { mid: number; h: number; boxes: TextBox[] }[] = [];
    for (const box of level) {
      const mid = box.y + box.h / 2;
      const last = clusters[clusters.length - 1];
      if (last && Math.abs(mid - last.mid) <= Math.min(last.h, box.h) * 0.45) {
        last.boxes.push(box);
        last.mid = (last.mid * (last.boxes.length - 1) + mid) / last.boxes.length;
        last.h = Math.max(last.h, box.h);
      } else {
        clusters.push({ mid, h: box.h, boxes: [box] });
      }
    }

    for (const cluster of clusters) {
      cluster.boxes.sort((p, q) => p.x - q.x);
      let text = "";
      let prevRight = -Infinity;
      const segments: { start: number; box: TextBox }[] = [];
      for (const box of cluster.boxes) {
        const gap = box.x - prevRight;
        const glue = text && !text.endsWith(" ") && !box.str.startsWith(" ") && gap > box.h * 0.12 ? " " : "";
        segments.push({ start: text.length + glue.length, box });
        text += glue + box.str;
        prevRight = Math.max(prevRight, box.x + box.w);
      }
      lines.push({ pageIndex: page.page, text, segments });
    }

    for (const box of page.items) {
      if (!box.horizontal) lines.push({ pageIndex: page.page, text: box.str, segments: [{ start: 0, box }] });
    }
  }
  return lines;
}

const PADDING = 1.5;

export async function findPhiRegions(
  bytes: Uint8Array,
  onProgress?: (pct: number, msg: string) => void,
): Promise<{ regions: Region[]; layout: PageTextLayout[]; wholeItems: number }> {
  const layout = await extractTextLayout(bytes, onProgress);
  const regions = phiRegionsIn(layout);
  return { regions, layout, wholeItems: regions.filter((r) => r.whole).length };
}

/** Pure part of findPhiRegions, exported for tests. */
export function phiRegionsIn(layout: PageTextLayout[]): Region[] {
  const regions: Region[] = [];
  for (const line of groupLines(layout)) {
    for (const { kind, re } of PHI_PATTERNS) {
      re.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = re.exec(line.text)) !== null) {
        if (!m[0].length) {
          re.lastIndex++;
          continue;
        }
        const hit = mapRange(line, m.index, m.index + m[0].length);
        if (!hit) continue;
        regions.push({
          pageIndex: line.pageIndex,
          rect: { x: hit.x - PADDING, y: hit.y - PADDING, w: hit.w + PADDING * 2, h: hit.h + PADDING * 2 },
          kind,
          value: m[0],
          whole: hit.whole,
        });
      }
    }
  }
  return regions;
}

export async function findStringRegions(bytes: Uint8Array, query: string, caseSensitive = false): Promise<Region[]> {
  if (!query.trim()) return [];
  return stringRegionsIn(await extractTextLayout(bytes), query, caseSensitive);
}

/** Pure part of findStringRegions, exported for tests. */
export function stringRegionsIn(layout: PageTextLayout[], query: string, caseSensitive = false): Region[] {
  const needle = caseSensitive ? query : query.toLowerCase();
  const regions: Region[] = [];
  if (!needle) return regions;

  for (const line of groupLines(layout)) {
    const text = caseSensitive ? line.text : line.text.toLowerCase();
    let from = 0;
    for (;;) {
      const idx = text.indexOf(needle, from);
      if (idx < 0) break;
      const hit = mapRange(line, idx, idx + needle.length);
      if (hit) {
        regions.push({
          pageIndex: line.pageIndex,
          rect: { x: hit.x - PADDING, y: hit.y - PADDING, w: hit.w + PADDING * 2, h: hit.h + PADDING * 2 },
          kind: "match",
          value: line.text.slice(idx, idx + needle.length),
          whole: hit.whole,
        });
      }
      from = idx + Math.max(1, needle.length);
    }
  }
  return regions;
}

/** Box covering characters [start, end) of a line. */
function mapRange(
  line: Line,
  start: number,
  end: number,
): { x: number; y: number; w: number; h: number; whole: boolean } | null {
  const touched = line.segments.filter((s) => s.start < end && s.start + s.box.str.length > start);
  if (!touched.length) return null;

  const top = Math.min(...touched.map((s) => s.box.y));
  const bottom = Math.max(...touched.map((s) => s.box.y + s.box.h));

  if (touched.some((s) => !s.box.horizontal)) {
    const left = Math.min(...touched.map((s) => s.box.x));
    const right = Math.max(...touched.map((s) => s.box.x + s.box.w));
    return { x: left, y: top, w: right - left, h: bottom - top, whole: true };
  }

  const first = touched[0];
  const last = touched[touched.length - 1];
  const charW = (s: Line["segments"][number]) => s.box.w / Math.max(1, s.box.str.length);
  const clampOff = (s: Line["segments"][number], off: number) => Math.max(0, Math.min(s.box.str.length, off));
  const x0 = first.box.x + clampOff(first, start - first.start) * charW(first);
  const x1 = last.box.x + clampOff(last, end - last.start) * charW(last);
  return { x: Math.min(x0, x1), y: top, w: Math.max(2, Math.abs(x1 - x0)), h: bottom - top, whole: false };
}

export type { PhiKind };
export { PHI_PATTERNS };
