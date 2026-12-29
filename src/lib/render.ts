// Showing pages and turning them into pictures, using pdf.js. Parsing happens in pdf.js's own worker.
import * as pdfjs from 'pdfjs-dist';
import type { PDFDocumentProxy, RenderTask } from 'pdfjs-dist';
import workerSource from 'pdfjs-dist/build/pdf.worker.min.mjs?raw';
import type { PageImage } from './types';

export type Pdf = PDFDocumentProxy;

pdfjs.GlobalWorkerOptions.workerSrc = URL.createObjectURL(new Blob([workerSource], { type: 'text/javascript' }));

const asset = (path: string) => new URL(`vendor/pdfjs/${path}/`, document.baseURI).href;

/** Reads only the parts of the file that are needed, so opening a 500 MB PDF does not load 500 MB. */
class BlobTransport extends pdfjs.PDFDataRangeTransport {
  constructor(private blob: Blob) { super(blob.size, null); }
  requestDataRange(begin: number, end: number) {
    void this.blob.slice(begin, end).arrayBuffer().then(b => this.onDataRange(begin, new Uint8Array(b)));
  }
}

export function openPdf(blob: Blob) {
  return pdfjs.getDocument({
    range: new BlobTransport(blob), disableAutoFetch: true, disableStream: true, rangeChunkSize: 1 << 18,
    cMapUrl: asset('cmaps'), standardFontDataUrl: asset('standard_fonts'), wasmUrl: asset('wasm'), iccUrl: asset('iccs'),
  });
}

export const isPasswordError = (e: unknown) => (e as Error)?.name === 'PasswordException';

const MAX_PIXELS = 16_000_000; // phones refuse larger canvases

export function drawPage(pdf: Pdf, index: number, canvas: HTMLCanvasElement, scaleFor: (w: number) => number) {
  let task: RenderTask | undefined;
  let stopped = false;
  const done = (async () => {
    const page = await pdf.getPage(index + 1);
    if (stopped) return null;
    const base = page.getViewport({ scale: 1 });
    const scale = Math.min(scaleFor(base.width), Math.sqrt(MAX_PIXELS / (base.width * base.height)));
    const viewport = page.getViewport({ scale });
    canvas.width = Math.max(1, Math.round(viewport.width));
    canvas.height = Math.max(1, Math.round(viewport.height));
    task = page.render({ canvas, viewport, background: '#ffffff' });
    await task.promise;
    return { w: base.width, h: base.height };
  })();
  return { done, cancel: () => { stopped = true; task?.cancel(); done.catch(() => {}); } };
}

const toBlob = (canvas: HTMLCanvasElement, type: string, quality?: number) =>
  new Promise<Blob>((ok, no) => canvas.toBlob(b => (b ? ok(b) : no(new RangeError('out of memory'))), type, quality));

const release = (canvas: HTMLCanvasElement) => { canvas.width = 0; canvas.height = 0; };

export interface Box { page: number; x: number; y: number; w: number; h: number }

/** Renders pages to JPEG. Boxes are fractions of the displayed page, measured from its top-left corner. */
export async function pagesToJpeg(pdf: Pdf, indices: number[], o: { dpi: number; quality: number; boxes?: Box[] }, onProgress: (done: number, total: number) => void) {
  const canvas = document.createElement('canvas');
  const out: { index: number; image: PageImage }[] = [];
  for (const index of indices) {
    const { w, h } = (await drawPage(pdf, index, canvas, () => o.dpi / 72).done)!;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#000';
    for (const b of o.boxes ?? []) {
      if (b.page !== index) continue;
      // Round outwards so no sliver of a letter is left at the edge.
      const [x1, y1] = [Math.floor(b.x * canvas.width), Math.floor(b.y * canvas.height)];
      const [x2, y2] = [Math.ceil((b.x + b.w) * canvas.width), Math.ceil((b.y + b.h) * canvas.height)];
      ctx.fillRect(x1, y1, x2 - x1, y2 - y1);
    }
    const jpeg = new Uint8Array(await (await toBlob(canvas, 'image/jpeg', o.quality)).arrayBuffer());
    out.push({ index, image: { jpeg, w, h } });
    onProgress(out.length, indices.length);
  }
  release(canvas);
  return out;
}

export async function pagesToFiles(pdf: Pdf, indices: number[], type: 'jpg' | 'png', dpi: number, onProgress: (done: number, total: number) => void) {
  const canvas = document.createElement('canvas');
  const out: { name: string; blob: Blob }[] = [];
  for (const index of indices) {
    await drawPage(pdf, index, canvas, () => dpi / 72).done;
    out.push({ name: `page-${String(index + 1).padStart(3, '0')}.${type}`, blob: await toBlob(canvas, type === 'jpg' ? 'image/jpeg' : 'image/png', 0.92) });
    onProgress(out.length, indices.length);
  }
  release(canvas);
  return out;
}

export async function pageText(pdf: Pdf, index: number) {
  const page = await pdf.getPage(index + 1);
  const { items } = await page.getTextContent();
  return items.map(i => ('str' in i ? i.str + (i.hasEOL ? '\n' : '') : '')).join('').trim();
}

/** Decodes any image the browser can show, applies its camera rotation, and drops its location and camera data. */
export async function normalizeImage(file: File) {
  const png = file.type === 'image/png';
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const k = Math.min(1, Math.sqrt(MAX_PIXELS / (bitmap.width * bitmap.height)));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * k);
  canvas.height = Math.round(bitmap.height * k);
  const ctx = canvas.getContext('2d')!;
  if (!png) { ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height); }
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const blob = await toBlob(canvas, png ? 'image/png' : 'image/jpeg', 0.92);
  release(canvas);
  return { blob, png };
}

// ---------- text for the editor ----------

export const TEXT_FONT = 'Helvetica, Arial, "Liberation Sans", sans-serif';
const PRINTABLE = /^[\n\x20-\x7e\xa0-\xff€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ]*$/;
export const isPrintable = (text: string) => PRINTABLE.test(text);

export function measureText(text: string, size: number) {
  const ctx = document.createElement('canvas').getContext('2d')!;
  ctx.font = `100px ${TEXT_FONT}`;
  const lines = text.split('\n');
  return { w: (Math.max(...lines.map(l => ctx.measureText(l).width)) * size) / 100, h: lines.length * size * 1.2 };
}

/** Text the PDF font cannot print (emoji, non-Latin scripts) is placed as a sharp picture instead. */
export function textToImage(text: string, size: number, color: string) {
  const { w, h } = measureText(text, size);
  const k = 4;
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.ceil(w * k));
  canvas.height = Math.max(1, Math.ceil(h * k));
  const ctx = canvas.getContext('2d')!;
  ctx.scale(k, k);
  ctx.font = `${size}px ${TEXT_FONT}`;
  ctx.fillStyle = color;
  text.split('\n').forEach((line, i) => ctx.fillText(line, 0, (0.947 + i * 1.2) * size));
  return { image: canvas.toDataURL('image/png'), w, h };
}
