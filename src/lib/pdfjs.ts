import * as pdfjsLib from "pdfjs-dist";
import PdfjsWorker from "pdfjs-dist/build/pdf.worker.min.mjs?worker&inline";
import type { PDFDocumentProxy } from "pdfjs-dist";

/**
 * pdf.js runtime.
 *
 * The worker bundle is compiled into the application chunk (`?worker&inline`),
 * so no request for a worker script ever leaves the origin. `useSystemFonts` is
 * on so the standard PDF fonts resolve from the host OS instead of a CDN, and
 * `isEvalSupported` is off so the CSP never has to permit `eval`.
 */

let workerBooted = false;

export function ensurePdfWorker(): void {
  if (workerBooted) return;
  try {
    pdfjsLib.GlobalWorkerOptions.workerPort = new PdfjsWorker();
  } catch (err) {
    console.warn("[ClearPacket] pdf.js worker unavailable, falling back to inline parsing", err);
  }
  workerBooted = true;
}

interface ClearPacketDocParams {
  isEvalSupported: boolean;
  useSystemFonts: boolean;
  disableAutoFetch: boolean;
  disableStream: boolean;
  disableRange: boolean;
  verbosity: number;
  data?: Uint8Array;
}

const BASE_PARAMS: ClearPacketDocParams = {
  isEvalSupported: false,
  useSystemFonts: true,
  disableAutoFetch: true,
  disableStream: true,
  disableRange: true,
  verbosity: 0,
};

interface Entry {
  bytes: Uint8Array;
  promise: Promise<PDFDocumentProxy>;
}

/**
 * Cache of open documents. An entry is only reused when it was opened from the
 * *same byte buffer* — so a fixed id such as "size-probe" can never hand back a
 * stale document after the file changed — and concurrent callers (e.g. 100
 * thumbnails of one file) share a single parse instead of each copying the file.
 */
const cache = new Map<string, Entry>();

/**
 * pdf.js shares ONE PDFWorker wrapper per worker port, and destroying any document
 * tears that wrapper down (including its reply channel). A load that overlaps a
 * destroy therefore never resolves. Every load and every destroy goes through this
 * single queue so they can never overlap.
 */
let lifecycle: Promise<unknown> = Promise.resolve();
function enqueue<T>(job: () => Promise<T>): Promise<T> {
  const run = lifecycle.then(job, job);
  lifecycle = run.catch(() => undefined);
  return run;
}

function dispose(entry: Entry): void {
  void enqueue(async () => {
    const doc = await entry.promise.catch(() => null);
    await doc?.destroy().catch(() => undefined);
  });
}

export function getPdfDoc(id: string, bytes: Uint8Array): Promise<PDFDocumentProxy> {
  ensurePdfWorker();
  const hit = cache.get(id);
  if (hit && hit.bytes === bytes) return hit.promise;
  if (hit) dispose(hit);

  // pdf.js transfers the buffer to its worker, so hand it a private copy.
  const promise = enqueue(() => pdfjsLib.getDocument({ ...BASE_PARAMS, data: bytes.slice() }).promise);
  const entry: Entry = { bytes, promise };
  cache.set(id, entry);
  promise.catch(() => {
    if (cache.get(id) === entry) cache.delete(id);
  });
  return promise;
}

export function releaseDoc(id: string): void {
  const hit = cache.get(id);
  if (!hit) return;
  cache.delete(id);
  dispose(hit);
}

export function releaseDocsByPrefix(prefix: string): void {
  for (const id of Array.from(cache.keys())) if (id.startsWith(prefix)) releaseDoc(id);
}

export function releaseAllDocs(): void {
  for (const id of Array.from(cache.keys())) releaseDoc(id);
}

export interface PageSize {
  width: number;
  height: number;
  rotation: number;
}

export async function getPageSizes(bytes: Uint8Array): Promise<PageSize[]> {
  const doc = await getPdfDoc("size-probe", bytes);
  const sizes: PageSize[] = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const viewport = page.getViewport({ scale: 1 });
    sizes.push({ width: viewport.width, height: viewport.height, rotation: page.rotate });
  }
  return sizes;
}

/** Rasterise one page into a canvas. `_docId` is accepted for backwards compatibility and ignored. */
export async function renderPageToCanvas(
  bytes: Uint8Array,
  pageNumber: number,
  scale: number,
  target?: HTMLCanvasElement,
  _docId?: string,
): Promise<HTMLCanvasElement> {
  void _docId;
  const doc = await getPdfDoc("render", bytes);
  const page = await doc.getPage(pageNumber);
  const viewport = page.getViewport({ scale });

  const canvas = target ?? document.createElement("canvas");
  const context = canvas.getContext("2d", { alpha: false })!;
  canvas.width = Math.max(1, Math.floor(viewport.width));
  canvas.height = Math.max(1, Math.floor(viewport.height));

  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, canvas.width, canvas.height);

  await page.render({ canvasContext: context, viewport, intent: "display" } as never).promise;
  return canvas;
}

/** Extract per-page text. Powers the PHI scan and the search module. */
export async function extractPagesText(
  bytes: Uint8Array,
  onProgress?: (page: number, total: number) => void,
): Promise<string[]> {
  const doc = await getPdfDoc("text-extract", bytes);
  const out: string[] = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const content = await page.getTextContent();
    let lastY: number | null = null;
    let text = "";
    for (const item of content.items as { str?: string; transform: number[] }[]) {
      if (typeof item.str !== "string") continue;
      if (lastY !== null && Math.abs(item.transform[5] - lastY) > 2) text += "\n";
      else if (text && !text.endsWith(" ") && !item.str.startsWith(" ")) text += " ";
      text += item.str;
      lastY = item.transform[5];
    }
    out.push(text.replace(/[ \t]+\n/g, "\n").trim());
    onProgress?.(i, doc.numPages);
  }
  return out;
}

export const pdfjsVersion = pdfjsLib.version;
