import {
  PDFDict,
  PDFDocument,
  PDFName,
  StandardFonts,
  degrees,
  rgb,
  type Color,
  type PDFFont,
  type PDFPage,
} from "@cantoo/pdf-lib";
import { renderPageToCanvas, getPageSizes, type PageSize } from "./pdfjs";
import { encodable, finalize, isolatePages, pageFrame, pruneUnreachable, stripIdentity } from "./pdfHygiene";

export type Progress = (pct: number, message: string) => void;

export interface Rect {
  x: number; // points on the page as displayed, origin top-left
  y: number;
  w: number;
  h: number;
}

export interface PageRef {
  fileId: string;
  pageIndex: number; // 0-based in the source document
  rotation: number; // absolute degrees: 0 | 90 | 180 | 270
}

export const LOAD_OPTS = { ignoreEncryption: true, updateMetadata: false, throwOnInvalidObject: false } as const;

/** Number of pages without building any thumbnails. */
export async function countPages(bytes: Uint8Array): Promise<number> {
  const doc = await PDFDocument.load(bytes, LOAD_OPTS);
  return doc.getPageCount();
}

export interface DocMetadata {
  title: string;
  author: string;
  subject: string;
  keywords: string;
  creator: string;
  producer: string;
  creationDate: string;
  modDate: string;
  pageCount: number;
  hasAcroForm: boolean;
  fieldCount: number;
  hasXmp: boolean;
  annotationCount: number;
  isEncrypted: boolean;
  pdfVersion: string;
}

/** "PDF 1.7" — from the parsed `%PDF-x.y` header. */
function pdfVersionOf(doc: PDFDocument): string {
  const header = (doc.context as unknown as { header?: { major?: unknown; minor?: unknown } }).header;
  if (header && header.major !== undefined && header.minor !== undefined) return `PDF ${header.major}.${header.minor}`;
  const m = /%PDF-(\d+\.\d+)/.exec(String(header ?? ""));
  return m ? `PDF ${m[1]}` : "PDF (unknown version)";
}

export async function readMetadata(bytes: Uint8Array): Promise<DocMetadata> {
  const doc = await PDFDocument.load(bytes, LOAD_OPTS);
  const iso = (d?: Date | undefined) => (d ? d.toISOString().replace("T", " ").slice(0, 19) + " UTC" : "—");
  let fieldCount = 0;
  let hasAcroForm = false;
  try {
    const form = doc.getForm();
    fieldCount = form.getFields().length;
    hasAcroForm = fieldCount > 0;
  } catch {
    hasAcroForm = false;
  }
  let annotationCount = 0;
  for (const page of doc.getPages()) {
    const annots = page.node.Annots();
    if (annots) annotationCount += annots.size();
  }
  const xmp = doc.catalog.get(PDFName.of("Metadata"));
  return {
    title: doc.getTitle() ?? "",
    author: doc.getAuthor() ?? "",
    subject: doc.getSubject() ?? "",
    keywords: (doc.getKeywords() ?? "") as string,
    creator: doc.getCreator() ?? "",
    producer: doc.getProducer() ?? "",
    creationDate: iso(doc.getCreationDate()),
    modDate: iso(doc.getModificationDate()),
    pageCount: doc.getPageCount(),
    hasAcroForm,
    fieldCount,
    hasXmp: Boolean(xmp),
    annotationCount,
    isEncrypted: Boolean((doc as unknown as { isEncrypted?: boolean }).isEncrypted),
    pdfVersion: pdfVersionOf(doc),
  };
}

// ─── merge / organize ─────────────────────────────────────────────────────────

/**
 * Build a brand new document from an explicit page list.
 * Pages that are left out are blanked in the (throw-away) source first, so nothing a kept page
 * points at — a link, a shared resource dictionary, a form-field tree — can carry them along.
 */
export async function buildFromPages(
  sources: { id: string; bytes: Uint8Array }[],
  refs: PageRef[],
  onProgress?: Progress,
): Promise<Uint8Array> {
  const target = await PDFDocument.create();
  const placed: (PDFPage | undefined)[] = new Array(refs.length);
  const fileIds = Array.from(new Set(refs.map((r) => r.fileId)));

  for (let f = 0; f < fileIds.length; f++) {
    const bytes = sources.find((s) => s.id === fileIds[f])?.bytes;
    if (!bytes) continue;
    const src = await PDFDocument.load(bytes, LOAD_OPTS);
    const total = src.getPageCount();
    const slots: number[] = [];
    refs.forEach((r, i) => {
      if (r.fileId === fileIds[f] && r.pageIndex >= 0 && r.pageIndex < total) slots.push(i);
    });
    if (!slots.length) continue;
    isolatePages(src, new Set(slots.map((i) => refs[i].pageIndex)));
    // One copy call per source, so fonts and images shared between its pages are stored once.
    const copied = await target.copyPages(src, slots.map((i) => refs[i].pageIndex));
    slots.forEach((slot, n) => {
      placed[slot] = copied[n];
    });
    onProgress?.(Math.round(((f + 1) / fileIds.length) * 85), `Copied pages from document ${f + 1} of ${fileIds.length}`);
  }

  refs.forEach((ref, i) => {
    const page = placed[i];
    if (!page) return;
    // Rotation chosen in the grid is added to whatever rotation the page already has.
    if (ref.rotation) page.setRotation(degrees((page.getRotation().angle + ref.rotation) % 360));
    target.addPage(page);
  });
  if (target.getPageCount() === 0) throw new Error("No pages selected — nothing to build.");
  onProgress?.(92, "Writing the new document…");
  return finalize(target);
}

// ─── split ────────────────────────────────────────────────────────────────────

export type SplitMode = "ranges" | "everyN" | "selected";

export async function splitDocument(
  bytes: Uint8Array,
  mode: SplitMode,
  options: { ranges: number[][]; everyN: number; selected: number[] },
  onProgress?: Progress,
): Promise<{ name: string; bytes: Uint8Array }[]> {
  const source = await PDFDocument.load(bytes, LOAD_OPTS);
  const total = source.getPageCount();
  const groups: number[][] = [];

  if (mode === "everyN") {
    const n = Math.max(1, Math.floor(options.everyN));
    for (let i = 0; i < total; i += n) {
      const g: number[] = [];
      for (let j = i; j < Math.min(i + n, total); j++) g.push(j);
      groups.push(g);
    }
  } else if (mode === "ranges") {
    groups.push(...options.ranges);
  } else {
    groups.push(options.selected);
  }

  const out: { name: string; bytes: Uint8Array }[] = [];
  for (let i = 0; i < groups.length; i++) {
    const group = groups[i].filter((p) => Number.isInteger(p) && p >= 0 && p < total);
    if (!group.length) continue;
    const target = await PDFDocument.create();
    // Each output must contain only its own pages, so the others are blanked for this copy
    // and the source is restored afterwards for the next group.
    const isolation = isolatePages(source, new Set(group));
    let copied: PDFPage[];
    try {
      copied = await target.copyPages(source, group);
    } finally {
      isolation.restore();
    }
    for (const p of copied) target.addPage(p);
    const label =
      mode === "everyN"
        ? `part-${i + 1}`
        : group.length === 1
          ? `page-${group[0] + 1}`
          : `pages-${group[0] + 1}-${group[group.length - 1] + 1}`;
    out.push({ name: `${label}.pdf`, bytes: await finalize(target) });
    onProgress?.(Math.round(((i + 1) / groups.length) * 100), `Built ${out.length} of ${groups.length}`);
  }
  if (!out.length) throw new Error("No page groups resolved for the requested split.");
  return out;
}

// ─── compress ─────────────────────────────────────────────────────────────────

export interface CompressionPreset {
  id: string;
  label: string;
  dpi: number;
  quality: number;
  greyscale?: boolean;
  note: string;
}

export const COMPRESSION_PRESETS: CompressionPreset[] = [
  {
    id: "print",
    label: "High Print",
    dpi: 300,
    quality: 0.92,
    note: "Clinical archives, payer audits, anything that may be printed and re-scanned.",
  },
  {
    id: "balanced",
    label: "Balanced Billing Packet",
    dpi: 150,
    quality: 0.8,
    note: "Default for clearing-house and payer portal submissions. OCR remains reliable.",
  },
  {
    id: "compact",
    label: "Compact Portal Upload",
    dpi: 96,
    quality: 0.62,
    note: "Tight upload ceilings (e.g. 5 MB portal limits). Fine text may soften.",
  },
];

/** Structural (lossless) rewrite: object streams + dropped cruft, images untouched. */
export async function losslessClean(bytes: Uint8Array): Promise<Uint8Array> {
  const doc = await PDFDocument.load(bytes, LOAD_OPTS);
  const pages = doc.getPages();
  for (const page of pages) {
    // Free the usual bloat sources that carry no clinical value.
    page.node.delete(PDFName.of("PieceInfo"));
    page.node.delete(PDFName.of("Metadata"));
    page.node.delete(PDFName.of("StructParents"));
  }
  doc.catalog.delete(PDFName.of("PieceInfo"));
  doc.catalog.delete(PDFName.of("StructTreeRoot"));
  doc.catalog.delete(PDFName.of("Metadata"));
  return finalize(doc);
}

export interface CompressResult {
  bytes: Uint8Array;
  before: number;
  after: number;
  method: "lossless" | "raster" | "none";
}

export async function compressPdf(
  bytes: Uint8Array,
  preset: CompressionPreset,
  onProgress?: Progress,
): Promise<CompressResult> {
  const before = bytes.byteLength;
  onProgress?.(4, "Lossless structural rewrite…");
  const cleaned = await losslessClean(bytes);
  let best: Uint8Array = cleaned;
  let method: CompressResult["method"] = "lossless";

  onProgress?.(14, `Rasterising at ${preset.dpi} DPI · quality ${Math.round(preset.quality * 100)}%…`);
  try {
    const raster = await rasterizePdf(bytes, preset, (pct, msg) => onProgress?.(14 + Math.round(pct * 0.8), msg));
    if (raster.byteLength < best.byteLength) {
      best = raster;
      method = "raster";
    }
  } catch {
    // Keep the lossless result if rasterisation is impossible (e.g. corrupt page).
  }

  const after = best.byteLength;
  if (after >= before) return { bytes, before, after: before, method: "none" };
  return { bytes: best, before, after, method };
}

/** Rebuild every page as a raster image — the mechanism used for permanent redaction too. */
export async function rasterizePdf(
  bytes: Uint8Array,
  preset: { dpi: number; quality: number; greyscale?: boolean },
  onProgress?: Progress,
): Promise<Uint8Array> {
  const sizes = await getPageSizes(bytes);
  const target = await PDFDocument.create();
  const scale = preset.dpi / 72;

  for (let i = 0; i < sizes.length; i++) {
    onProgress?.(((i + 1) / sizes.length) * 92, `Rasterising page ${i + 1} of ${sizes.length}`);
    const canvas = await renderPageToCanvas(bytes, i + 1, scale, undefined, `raster-${Date.now()}`);
    if (preset.greyscale) greyScaleCanvas(canvas);
    const dataUrl = canvas.toDataURL("image/jpeg", preset.quality);
    canvas.width = 0;
    canvas.height = 0;

    const jpg = dataUrlToBytes(dataUrl);
    const image = await target.embedJpg(jpg);
    const w = sizes[i].width;
    const h = sizes[i].height;
    const page = target.addPage([w, h]);
    page.drawImage(image, { x: 0, y: 0, width: w, height: h });
  }
  onProgress?.(96, "Serialising compressed document…");
  return finalize(target);
}

function greyScaleCanvas(canvas: HTMLCanvasElement) {
  const ctx = canvas.getContext("2d")!;
  const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const g = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    d[i] = d[i + 1] = d[i + 2] = g;
  }
  ctx.putImageData(img, 0, 0);
}

function dataUrlToBytes(dataUrl: string): Uint8Array {
  const base64 = dataUrl.split(",")[1];
  const bin = atob(base64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

// ─── convert ──────────────────────────────────────────────────────────────────

export async function pdfToImages(
  bytes: Uint8Array,
  opts: { format: "image/jpeg" | "image/png"; dpi: number; quality: number },
  onProgress?: Progress,
): Promise<{ name: string; blob: Blob }[]> {
  const sizes = await getPageSizes(bytes);
  const scale = opts.dpi / 72;
  const out: { name: string; blob: Blob }[] = [];
  const ext = opts.format === "image/png" ? "png" : "jpg";

  for (let i = 0; i < sizes.length; i++) {
    onProgress?.(((i + 1) / sizes.length) * 100, `Rendering page ${i + 1} of ${sizes.length}`);
    const canvas = await renderPageToCanvas(bytes, i + 1, scale, undefined, `img-${Date.now()}`);
    const blob = await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(
        (b) => (b ? resolve(b) : reject(new Error("Canvas encoding failed"))),
        opts.format,
        opts.quality,
      ),
    );
    canvas.width = 0;
    canvas.height = 0;
    out.push({ name: `page-${String(i + 1).padStart(3, "0")}.${ext}`, blob });
  }
  return out;
}

export type ImageFit = "fit" | "fill" | "actual";

export async function imagesToPdf(
  items: { name: string; bytes: Uint8Array; type: string }[],
  opts: { pageSize: "auto" | "letter" | "a4"; orientation: "auto" | "portrait" | "landscape"; margin: number; fit: ImageFit },
  onProgress?: Progress,
): Promise<Uint8Array> {
  const target = await PDFDocument.create();
  const LETTER: [number, number] = [612, 792];
  const A4: [number, number] = [595.28, 841.89];

  for (let i = 0; i < items.length; i++) {
    onProgress?.(((i + 1) / items.length) * 100, `Embedding ${items[i].name}`);
    const bytes = items[i].bytes;
    let image;
    if (items[i].type.includes("png")) image = await target.embedPng(bytes);
    else if (items[i].type.includes("jpg") || items[i].type.includes("jpeg")) image = await target.embedJpg(bytes);
    else {
      // WebP / GIF / BMP → decode through canvas, re-encode as JPEG.
      const url = URL.createObjectURL(new Blob([bytes as unknown as BlobPart], { type: items[i].type }));
      try {
        const el = await loadImage(url);
        const c = document.createElement("canvas");
        c.width = el.naturalWidth;
        c.height = el.naturalHeight;
        c.getContext("2d")!.drawImage(el, 0, 0);
        image = await target.embedJpg(dataUrlToBytes(c.toDataURL("image/jpeg", 0.92)));
        c.width = 0;
        c.height = 0;
      } finally {
        URL.revokeObjectURL(url);
      }
    }

    const iw = image.width;
    const ih = image.height;

    if (opts.pageSize === "auto") {
      const page = target.addPage([iw + opts.margin * 2, ih + opts.margin * 2]);
      page.drawImage(image, { x: opts.margin, y: opts.margin, width: iw, height: ih });
      continue;
    }

    const base = opts.pageSize === "letter" ? LETTER : A4;
    const landscape = opts.orientation === "landscape" || (opts.orientation === "auto" && iw > ih);
    const [pw, ph] = landscape ? [base[1], base[0]] : base;
    const page = target.addPage([pw, ph]);
    const box = { w: pw - opts.margin * 2, h: ph - opts.margin * 2 };

    let w = box.w;
    let h = (ih / iw) * w;
    if (h > box.h) {
      h = box.h;
      w = (iw / ih) * h;
    }
    if (opts.fit === "fill") {
      w = box.w;
      h = box.h;
    } else if (opts.fit === "actual") {
      // 1 px = 1 pt, shrunk proportionally only if it would not fit on the page.
      const k = Math.min(1, pw / iw, ph / ih);
      w = iw * k;
      h = ih * k;
    }
    page.drawImage(image, {
      x: (pw - w) / 2,
      y: (ph - h) / 2,
      width: w,
      height: h,
    });
  }
  return finalize(target);
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Unsupported or corrupt image"));
    img.src = src;
  });
}

const FONT_WIDTH_RATIO = 0.5;

/** Minimal-but-real flowable text renderer used for DOCX / CSV / TXT → PDF. */
export async function textToPdf(
  blocks: { text: string; heading?: boolean }[],
  opts: { title: string; mono?: boolean },
): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const regular = await doc.embedFont(opts.mono ? StandardFonts.Courier : StandardFonts.Helvetica);
  const bold = await doc.embedFont(opts.mono ? StandardFonts.CourierBold : StandardFonts.HelveticaBold);

  const W = 612;
  const H = 792;
  const M = 54;
  let page: PDFPage = doc.addPage([W, H]);
  let y = H - M;
  const maxW = W - M * 2;

  const write = (text: string, size: number, font: PDFFont, gap: number) => {
    const lines = wrap(encodable(font, text), maxW, font, size);
    for (const line of lines) {
      if (y - size < M) {
        page = doc.addPage([W, H]);
        y = H - M;
      }
      page.drawText(line, { x: M, y: y - size, size, font, color: rgb(0.07, 0.16, 0.18) });
      y -= size * 1.42;
    }
    y -= gap;
  };

  for (const block of blocks) {
    if (block.heading) write(block.text, 15, bold, 6);
    else write(block.text, 10.5, regular, 4);
  }
  // `opts.title` is deliberately NOT written into the Info dictionary: file names in billing
  // routinely contain patient names. finalize() blanks document info like every other save.
  void opts.title;
  return finalize(doc);
}

function wrap(text: string, maxW: number, font: PDFFont, size: number): string[] {
  const out: string[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    if (!rawLine.trim()) {
      out.push("");
      continue;
    }
    const words = rawLine.split(/\s+/);
    let line = "";
    for (const word of words) {
      const candidate = line ? `${line} ${word}` : word;
      const width = font.widthOfTextAtSize(candidate, size);
      if (width > maxW && line) {
        out.push(line);
        line = word;
      } else if (width > maxW && !line) {
        // Single token longer than the line: hard break on estimated glyph width.
        const limit = Math.max(1, Math.floor(maxW / (size * FONT_WIDTH_RATIO)));
        for (let i = 0; i < word.length; i += limit) out.push(word.slice(i, i + limit));
        line = "";
      } else {
        line = candidate;
      }
    }
    if (line) out.push(line);
  }
  return out;
}

// ─── stamping: watermark, page numbers, header/footer ────────────────────────

export interface StampOptions {
  watermark?: { text: string; opacity: number; size: number; angle: number; color: [number, number, number]; diagonal: boolean };
  pageNumbers?: { position: "bottom-center" | "bottom-right" | "bottom-left" | "top-right"; startAt: number; size: number; format: string };
  headerText?: string;
  footerText?: string;
  headerSize?: number;
}

/** "Page {n} of {total}" → "Page 3 of 12". Every occurrence is replaced. */
export function pageLabel(format: string, n: number, total: number): string {
  return format.split("{n}").join(String(n)).split("{total}").join(String(total));
}

export async function stampDocument(bytes: Uint8Array, opts: StampOptions): Promise<Uint8Array> {
  const doc = await PDFDocument.load(bytes, LOAD_OPTS);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const plain = await doc.embedFont(StandardFonts.Helvetica);
  const pages = doc.getPages();
  const startAt = opts.pageNumbers?.startAt ?? 1;
  const grey = rgb(0.42, 0.46, 0.48);
  const oneLine = (font: PDFFont, text: string) => encodable(font, text).replace(/\n/g, " ");

  pages.forEach((page, idx) => {
    // Positions are worked out on the page as it is displayed and then mapped into the page's own
    // coordinates, so stamps stay upright and in place on rotated or cropped pages.
    const frame = pageFrame(page);
    const W = frame.width;
    const H = frame.height;
    const put = (text: string, sx: number, baseline: number, size: number, font: PDFFont, color: Color, opacity = 1, angle = 0) => {
      const p = frame.point(sx, baseline);
      page.drawText(text, { x: p.x, y: p.y, size, font, color, opacity, rotate: degrees(frame.rotation + angle) });
    };

    if (opts.watermark?.text) {
      const wm = opts.watermark;
      const text = oneLine(bold, wm.text);
      const tw = bold.widthOfTextAtSize(text, wm.size);
      const theta = wm.diagonal ? (wm.angle * Math.PI) / 180 : 0;
      const drop = wm.size * 0.35; // about half the cap height, so the text is centred on the page
      const sx = wm.diagonal ? W / 2 - (tw / 2) * Math.cos(theta) + drop * Math.sin(theta) : Math.min(48, W * 0.08);
      const sy = wm.diagonal ? H / 2 + (tw / 2) * Math.sin(theta) + drop * Math.cos(theta) : H / 2 + drop;
      put(text, sx, sy, wm.size, bold, rgb(wm.color[0], wm.color[1], wm.color[2]), wm.opacity, wm.diagonal ? wm.angle : 0);
    }

    if (opts.pageNumbers) {
      const pn = opts.pageNumbers;
      const label = oneLine(plain, pageLabel(pn.format, startAt + idx, startAt + pages.length - 1));
      const w = plain.widthOfTextAtSize(label, pn.size);
      const baseline = pn.position.startsWith("top") ? 26 : H - 18;
      const sx = pn.position.endsWith("left") ? 48 : pn.position.endsWith("right") ? W - 48 - w : W / 2 - w / 2;
      put(label, sx, baseline, pn.size, plain, rgb(0.32, 0.36, 0.38));
    }

    const size = opts.headerSize ?? 8;
    const header = oneLine(plain, (opts.headerText ?? "").trim());
    if (header) put(header, W - 48 - plain.widthOfTextAtSize(header, size), 18 + size, size, plain, grey);

    const footer = oneLine(plain, (opts.footerText ?? "").trim());
    if (footer) put(footer, 48, H - 16 - size, size, plain, grey);
  });

  return finalize(doc);
}

// ─── encryption ───────────────────────────────────────────────────────────────

export interface EncryptOptions {
  userPassword: string;
  ownerPassword?: string;
  algorithm: "AES-256" | "AES-128";
  permissions: {
    printing: boolean | "lowResolution" | "highResolution";
    modifying: boolean;
    copying: boolean;
    annotating: boolean;
    fillingForms: boolean;
    contentAccessibility: boolean;
    documentAssembly: boolean;
  };
}

export async function encryptPdf(bytes: Uint8Array, opts: EncryptOptions): Promise<Uint8Array> {
  const doc = await PDFDocument.load(bytes, LOAD_OPTS);
  // Same hygiene as every other save, done before the security handler is attached.
  stripIdentity(doc);
  await doc.flush();
  pruneUnreachable(doc);
  doc.encrypt({
    userPassword: opts.userPassword,
    ownerPassword: opts.ownerPassword || opts.userPassword,
    algorithm: opts.algorithm,
    permissions: opts.permissions,
  });
  return doc.save({ useObjectStreams: false });
}

// ─── forms ────────────────────────────────────────────────────────────────────

export interface FormFieldInfo {
  name: string;
  type: string;
  value: string;
}

export async function listFormFields(bytes: Uint8Array): Promise<FormFieldInfo[]> {
  const doc = await PDFDocument.load(bytes, LOAD_OPTS);
  const form = doc.getForm();
  return form.getFields().map((f) => {
    let value = "";
    try {
      const v = (f as unknown as { getText?: () => string | undefined }).getText?.();
      value = v === undefined || v === null ? "" : String(v);
    } catch {
      value = "";
    }
    const ctor = f.constructor.name.replace(/^PDF/, "");
    return { name: f.getName(), type: ctor, value: value.slice(0, 80) };
  });
}

export async function flattenForms(bytes: Uint8Array): Promise<{ bytes: Uint8Array; fields: number }> {
  const doc = await PDFDocument.load(bytes, LOAD_OPTS);
  const form = doc.getForm();
  const fields = form.getFields().length;
  if (!fields) throw new Error("This document has no interactive form fields to flatten.");
  form.flatten();
  return { bytes: await finalize(doc), fields };
}

// ─── metadata scrubbing ───────────────────────────────────────────────────────

export interface ScrubOptions {
  annotations: boolean;
  javascript: boolean;
  embeddedFiles: boolean;
  /** Kept for the UI; thumbnails are now removed on every save. */
  thumbnails: boolean;
}

export async function scrubMetadata(bytes: Uint8Array, opts: ScrubOptions): Promise<Uint8Array> {
  const doc = await PDFDocument.load(bytes, LOAD_OPTS);
  const catalog = doc.catalog;
  const name = (s: string) => PDFName.of(s);

  for (const key of ["StructTreeRoot", "SpiderInfo", "PageMode"]) catalog.delete(name(key));

  const names = catalog.lookup(name("Names"));
  if (names instanceof PDFDict) {
    if (opts.javascript) names.delete(name("JavaScript"));
    if (opts.embeddedFiles) names.delete(name("EmbeddedFiles"));
  }
  if (opts.javascript) {
    catalog.delete(name("OpenAction"));
    catalog.delete(name("AA"));
  }
  if (opts.embeddedFiles) catalog.delete(name("AF"));

  for (const page of doc.getPages()) {
    if (opts.annotations) page.node.delete(name("Annots"));
    if (opts.javascript) page.node.delete(name("AA"));
  }

  // finalize() blanks the Info dictionary, removes XMP and thumbnails, and — the part that
  // matters — deletes the objects themselves instead of only un-linking them.
  return finalize(doc);
}

// ─── permanent redaction ──────────────────────────────────────────────────────

export interface RedactOptions {
  boxes: Record<number, Rect[]>; // 0-based page index → rectangles on the page as displayed
  fill: [number, number, number];
}

/** Turns one page into an image with the boxes painted in. Replaceable so the logic can be tested without a browser. */
export type Rasterizer = (pageIndex: number, boxes: Rect[]) => Promise<{ jpg: Uint8Array; width: number; height: number }>;

function canvasRasterizer(bytes: Uint8Array, fill: [number, number, number]): Rasterizer {
  let sizes: PageSize[] | null = null;
  return async (i, boxes) => {
    sizes ??= await getPageSizes(bytes);
    const size = sizes[i];
    // 2× PDF scale ≈ 144 DPI — enough for clinical legibility.
    const canvas = await renderPageToCanvas(bytes, i + 1, 2);
    const ctx = canvas.getContext("2d", { alpha: false })!;
    const sx = canvas.width / size.width;
    const sy = canvas.height / size.height;
    ctx.fillStyle = `rgb(${fill.map((c) => Math.round(c * 255)).join(",")})`;
    // Boxes and the raster share the same space (page as displayed, origin top-left).
    for (const box of boxes) ctx.fillRect(box.x * sx, box.y * sy, Math.max(2, box.w * sx), Math.max(2, box.h * sy));
    const jpg = dataUrlToBytes(canvas.toDataURL("image/jpeg", 0.94));
    canvas.width = 0;
    canvas.height = 0;
    return { jpg, width: size.width, height: size.height };
  };
}

/**
 * TRUE redaction. Every page with a box is turned into an image with the box painted in, and
 * the output is a brand-new document, so the original text, vectors and hidden layers are gone.
 *
 * Pages without a box are copied as they are — but only after `isolatePages` has made sure a
 * copied page cannot carry a redacted page along through a link, a shared resource dictionary
 * or the form-field tree. A page that shares content with a redacted page and cannot be proven
 * independent is turned into an image as well (reported in `alsoRasterized`).
 */
export async function redactDocument(
  bytes: Uint8Array,
  opts: RedactOptions,
  onProgress?: Progress,
  rasterize?: Rasterizer,
): Promise<{ bytes: Uint8Array; redactedPages: number[]; alsoRasterized: number[] }> {
  const source = await PDFDocument.load(bytes, LOAD_OPTS);
  const total = source.getPageCount();
  const boxed = new Set(
    Object.entries(opts.boxes)
      .filter(([, list]) => list.length > 0)
      .map(([k]) => Number(k))
      .filter((i) => Number.isInteger(i) && i >= 0 && i < total),
  );
  if (!boxed.size) throw new Error("Draw at least one redaction box first.");

  const keep = new Set<number>();
  for (let i = 0; i < total; i++) if (!boxed.has(i)) keep.add(i);

  // A page that cannot be proven independent is treated like a redacted one, which can in turn
  // affect other pages — repeat until the set is stable.
  let isolation = isolatePages(source, keep);
  while (isolation.unsafe.length) {
    isolation.restore();
    for (const i of isolation.unsafe) keep.delete(i);
    isolation = isolatePages(source, keep);
  }
  const alsoRasterized: number[] = [];
  for (let i = 0; i < total; i++) if (!keep.has(i) && !boxed.has(i)) alsoRasterized.push(i);

  const draw = rasterize ?? canvasRasterizer(bytes, opts.fill);
  const target = await PDFDocument.create();
  const kept = Array.from(keep).sort((a, b) => a - b);
  const copies = kept.length ? await target.copyPages(source, kept) : [];
  const copyOf = new Map<number, PDFPage>(kept.map((i, n) => [i, copies[n]]));

  for (let i = 0; i < total; i++) {
    const copy = copyOf.get(i);
    onProgress?.(Math.round(((i + 1) / total) * 94), copy ? `Preserving page ${i + 1}` : `Burning redactions on page ${i + 1}`);
    if (copy) {
      target.addPage(copy);
      continue;
    }
    const raster = await draw(i, opts.boxes[i] ?? []);
    const image = await target.embedJpg(raster.jpg);
    const page = target.addPage([raster.width, raster.height]);
    page.drawImage(image, { x: 0, y: 0, width: raster.width, height: raster.height });
  }

  onProgress?.(97, "Serialising redacted packet…");
  return { bytes: await finalize(target), redactedPages: Array.from(boxed).sort((a, b) => a - b), alsoRasterized };
}

// ─── annotation burning ───────────────────────────────────────────────────────

export type AnnotationKind = "text" | "check" | "date" | "highlight" | "signature" | "field";

export interface Annotation {
  id: string;
  kind: AnnotationKind;
  pageIndex: number; // 0-based
  // Position and size on the page as displayed, in points, origin top-left.
  x: number;
  y: number;
  w: number;
  h: number;
  text?: string;
  size?: number;
  color?: string; // hex
  strokeWidth?: number;
  points?: { x: number; y: number }[];
  dataUrl?: string; // signature raster
}

export async function burnAnnotations(
  bytes: Uint8Array,
  annotations: Annotation[],
  onProgress?: Progress,
): Promise<Uint8Array> {
  const doc = await PDFDocument.load(bytes, LOAD_OPTS);
  const helv = await doc.embedFont(StandardFonts.Helvetica);
  const helvBold = await doc.embedFont(StandardFonts.HelveticaBold);
  const pages = doc.getPages();
  const oneLine = (font: PDFFont, text: string) => encodable(font, text).replace(/\n/g, " ");

  let done = 0;
  for (const a of annotations) {
    const page = pages[a.pageIndex];
    if (page) {
      // Marks are placed where they were put on screen, including on rotated or cropped pages.
      const frame = pageFrame(page);
      const rotate = degrees(frame.rotation);
      const text = (value: string, sx: number, baseline: number, size: number, font: PDFFont, color: Color) => {
        if (!value) return;
        const p = frame.point(sx, baseline);
        page.drawText(value, { x: p.x, y: p.y, size, font, color, rotate });
      };

      switch (a.kind) {
        case "text": {
          const size = a.size ?? 12;
          const color = hexToRgb(a.color ?? "#111827");
          wrap(encodable(helv, a.text ?? ""), a.w, helv, size).forEach((line, i) => {
            text(line, a.x, a.y + (i + 1) * size * 1.25, size, helv, color);
          });
          break;
        }
        case "date": {
          const size = a.size ?? 11;
          text(oneLine(helvBold, a.text || new Date().toLocaleDateString()), a.x, a.y + size, size, helvBold, hexToRgb(a.color ?? "#1e293b"));
          break;
        }
        case "check": {
          // Drawn as two strokes: the standard PDF fonts have no check-mark glyph.
          const color = hexToRgb(a.color ?? "#0f766e");
          const thickness = Math.max(1.2, Math.min(a.w, a.h) * 0.12);
          const [p0, p1, p2] = [
            [0.18, 0.55],
            [0.42, 0.8],
            [0.84, 0.2],
          ].map(([fx, fy]) => frame.point(a.x + a.w * fx, a.y + a.h * fy));
          page.drawLine({ start: p0, end: p1, thickness, color });
          page.drawLine({ start: p1, end: p2, thickness, color });
          break;
        }
        case "highlight": {
          page.drawRectangle({ ...frame.rect(a.x, a.y, a.w, a.h), color: hexToRgb(a.color ?? "#fde047"), opacity: 0.42 });
          break;
        }
        case "signature": {
          if (a.dataUrl) {
            const png = await doc.embedPng(dataUrlToBytes(a.dataUrl));
            const p = frame.point(a.x, a.y + a.h);
            page.drawImage(png, { x: p.x, y: p.y, width: a.w, height: a.h, rotate });
          }
          break;
        }
        case "field": {
          const size = a.size ?? 11;
          page.drawRectangle({ ...frame.rect(a.x, a.y, a.w, a.h), borderColor: rgb(0.55, 0.6, 0.62), borderWidth: 0.8 });
          text(oneLine(helv, a.text ?? ""), a.x + 4, a.y + size + 3, size, helv, rgb(0.1, 0.16, 0.18));
          break;
        }
      }
    }
    done++;
    onProgress?.(Math.round((done / annotations.length) * 100), `Burning annotation ${done} of ${annotations.length}`);
  }

  return finalize(doc);
}

export function hexToRgb(hex: string) {
  const clean = hex.replace("#", "");
  const full = clean.length === 3 ? clean.split("").map((c) => c + c).join("") : clean;
  const num = parseInt(full.slice(0, 6) || "000000", 16);
  return rgb(((num >> 16) & 255) / 255, ((num >> 8) & 255) / 255, (num & 255) / 255);
}
