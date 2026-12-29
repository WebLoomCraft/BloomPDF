import { getPdfDoc } from "./pdfjs";
import { PHI_PATTERNS, type PhiKind } from "./phiScan";

export interface TextBox {
  str: string;
  x: number; // left edge, PDF points, screen space (top-left origin)
  y: number; // top edge
  w: number;
  h: number;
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
}

/**
 * Pull every text item with its bounding box. Coordinates are normalised to the
 * same screen space the annotation editor uses, so a box found here can be fed
 * straight into the redaction burner.
 */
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

    for (const raw of content.items as any[]) {
      if (typeof raw.str !== "string" || !raw.str.trim()) continue;
      const t = raw.transform as number[];
      const w = raw.width ?? 0;
      const h = Math.abs(raw.height ?? t[3] ?? 10) || 10;
      const pageH = viewport.height;
      const x = t[4];
      const baseline = t[5];
      const top = pageH - baseline - h;
      items.push({ str: raw.str, x, y: top, w, h });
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

function groupLines(layout: PageTextLayout[]): Line[] {
  const lines: Line[] = [];
  for (const page of layout) {
    const buckets = new Map<number, TextBox[]>();
    for (const item of page.items) {
      const key = Math.round(item.y / 3);
      const arr = buckets.get(key) ?? [];
      arr.push(item);
      buckets.set(key, arr);
    }
    for (const arr of buckets.values()) {
      arr.sort((a, b) => a.x - b.x);
      let text = "";
      const segments: { start: number; box: TextBox }[] = [];
      for (const box of arr) {
        const glue = text && !text.endsWith(" ") ? " " : "";
        segments.push({ start: text.length + glue.length, box });
        text += glue + box.str;
      }
      lines.push({ pageIndex: page.page, text, segments });
    }
  }
  return lines;
}

const PADDING = 1.5;

export async function findPhiRegions(
  bytes: Uint8Array,
  onProgress?: (pct: number, msg: string) => void,
): Promise<{ regions: Region[]; layout: PageTextLayout[]; rotatedSkipped: number }> {
  const layout = await extractTextLayout(bytes, onProgress);
  const lines = groupLines(layout);
  const regions: Region[] = [];
  let rotatedSkipped = 0;

  for (const line of lines) {
    for (const { kind, re } of PHI_PATTERNS) {
      re.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = re.exec(line.text)) !== null) {
        const start = m.index;
        const end = m.index + m[0].length;
        const hit = mapRange(line, start, end);
        if (!hit) continue;
        if (hit.rotated) {
          rotatedSkipped++;
          continue;
        }
        regions.push({
          pageIndex: line.pageIndex,
          rect: {
            x: hit.x - PADDING,
            y: hit.y - PADDING,
            w: hit.w + PADDING * 2,
            h: hit.h + PADDING * 2,
          },
          kind,
          value: m[0],
        });
      }
    }
  }
  return { regions, layout, rotatedSkipped };
}

export async function findStringRegions(
  bytes: Uint8Array,
  query: string,
  caseSensitive = false,
): Promise<Region[]> {
  if (!query.trim()) return [];
  const layout = await extractTextLayout(bytes);
  const lines = groupLines(layout);
  const haystack = caseSensitive ? query : query.toLowerCase();
  const regions: Region[] = [];

  for (const line of lines) {
    const text = caseSensitive ? line.text : line.text.toLowerCase();
    let from = 0;
    for (;;) {
      const idx = text.indexOf(haystack, from);
      if (idx < 0) break;
      const hit = mapRange(line, idx, idx + query.length);
      if (hit && !hit.rotated) {
        regions.push({
          pageIndex: line.pageIndex,
          rect: { x: hit.x - 1, y: hit.y - 1, w: hit.w + 2, h: hit.h + 2 },
          kind: "match",
          value: query,
        });
      }
      from = idx + Math.max(1, query.length);
    }
  }
  return regions;
}

function mapRange(
  line: Line,
  start: number,
  end: number,
): { x: number; y: number; w: number; h: number; rotated: boolean } | null {
  const firstSeg = line.segments.find((s) => s.start <= start && start < s.start + s.box.str.length);
  const lastSeg = [...line.segments].reverse().find((s) => s.start < end && end <= s.start + s.box.str.length);
  const anchor = firstSeg ?? line.segments[0];
  const tail = lastSeg ?? line.segments[line.segments.length - 1];
  if (!anchor || !tail) return null;

  const fOff = start - anchor.start;
  const fCharW = anchor.box.w / Math.max(1, anchor.box.str.length);
  const x0 = anchor.box.x + Math.max(0, Math.min(anchor.box.w, fOff * fCharW));
  const lOff = end - tail.start;
  const lCharW = tail.box.w / Math.max(1, tail.box.str.length);
  const x1 = tail.box.x + Math.max(0, Math.min(tail.box.w, lOff * lCharW));

  const y = Math.min(anchor.box.y, tail.box.y);
  const h = Math.max(anchor.box.h, tail.box.h);
  const rotated = Math.abs(anchor.box.w - 0) < 0 && false;
  void rotated;
  return {
    x: Math.min(x0, x1),
    y,
    w: Math.max(2, Math.abs(x1 - x0)),
    h,
    rotated: false,
  };
}

export type { PhiKind };
export { PHI_PATTERNS };
