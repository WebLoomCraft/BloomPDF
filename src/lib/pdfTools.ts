import {
  PDFDocument,
    PDFName,
  StandardFonts,
  degrees,
  rgb,
  type PDFFont,
  type PDFPage,
} from "@cantoo/pdf-lib";
import { renderPageToCanvas, getPageSizes } from "./pdfjs";

export type Progress = (pct: number, message: string) => void;

export interface Rect {
  x: number; // PDF points, origin bottom-left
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
    pdfVersion: String((doc.context as unknown as { header?: PDFName }).header ?? "1.7").replace("/", "PDF "),
  };
}

// ─── merge / organize ─────────────────────────────────────────────────────────

/** Build a brand new document from an explicit page list. Metadata never survives this path. */
export async function buildFromPages(
  sources: { id: string; bytes: Uint8Array }[],
  refs: PageRef[],
  onProgress?: Progress,
): Promise<Uint8Array> {
  const target = await PDFDocument.create();
  const cache = new Map<string, PDFDocument>();

  for (let i = 0; i < refs.length; i++) {
    const ref = refs[i];
    let src = cache.get(ref.fileId);
    if (!src) {
      const bytes = sources.find((s) => s.id === ref.fileId)?.bytes;
      if (!bytes) continue;
      src = await PDFDocument.load(bytes, LOAD_OPTS);
      cache.set(ref.fileId, src);
    }
    const [copied] = await target.copyPages(src, [ref.pageIndex]);
    if (ref.rotation) copied.setRotation(degrees(ref.rotation));
    target.addPage(copied);
    onProgress?.(Math.round(((i + 1) / refs.length) * 90), `Copying page ${i + 1} of ${refs.length}`);
  }
  if (target.getPageCount() === 0) throw new Error("No pages selected — nothing to build.");
  return target.save({ useObjectStreams: true });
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
    groups.push(...options.ranges.filter((g) => g.length));
  } else {
    groups.push(options.selected.filter((i) => i >= 0 && i < total));
  }

  if (!groups.length) throw new Error("No page groups resolved for the requested split.");

  const out: { name: string; bytes: Uint8Array }[] = [];
  for (let i = 0; i < groups.length; i++) {
    const target = await PDFDocument.create();
    const copied = await target.copyPages(source, groups[i]);
    for (const p of copied) target.addPage(p);
    const label =
      mode === "everyN"
        ? `part-${i + 1}`
        : groups[i].length === 1
          ? `page-${groups[i][0] + 1}`
          : `pages-${groups[i][0] + 1}-${groups[i][groups[i].length - 1] + 1}`;
    out.push({ name: `${label}.pdf`, bytes: await target.save({ useObjectStreams: true }) });
    onProgress?.(Math.round(((i + 1) / groups.length) * 100), `Built ${out.length} of ${groups.length}`);
  }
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
  return doc.save({ useObjectStreams: true });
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
  return target.save({ useObjectStreams: true });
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
      w = Math.min(iw, pw);
      h = Math.min(ih, ph);
    }
    page.drawImage(image, {
      x: (pw - w) / 2,
      y: (ph - h) / 2,
      width: w,
      height: h,
    });
  }
  return target.save({ useObjectStreams: true });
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
    const lines = wrap(text, maxW, font, size);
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
  if (doc.getPageCount() > 0) {
    doc.setTitle(opts.title);
  }
  return doc.save({ useObjectStreams: true });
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

export async function stampDocument(bytes: Uint8Array, opts: StampOptions): Promise<Uint8Array> {
  const doc = await PDFDocument.load(bytes, LOAD_OPTS);
  const font = await doc.embedFont(StandardFonts.HelveticaBold);
  const plain = await doc.embedFont(StandardFonts.Helvetica);
  const pages = doc.getPages();
  const startAt = opts.pageNumbers?.startAt ?? 1;

  pages.forEach((page, idx) => {
    const { width, height } = page.getSize();

    if (opts.watermark?.text) {
      const wm = opts.watermark;
      const color = rgb(wm.color[0], wm.color[1], wm.color[2]);
      const textWidth = font.widthOfTextAtSize(wm.text, wm.size);
      const diagonal = wm.diagonal;
      page.drawText(wm.text, {
        x: diagonal ? width / 2 - textWidth / 2 : 48,
        y: diagonal ? height / 2 - wm.size / 2 : height / 2 - wm.size,
        size: wm.size,
        font,
        color,
        opacity: wm.opacity,
        rotate: degrees(diagonal ? wm.angle : 0),
      });
    }

    if (opts.pageNumbers) {
      const pn = opts.pageNumbers;
      const label = pn.format.replace("{n}", String(startAt + idx)).replace("{total}", String(pages.length));
      const w = plain.widthOfTextAtSize(label, pn.size);
      const y = pn.position.startsWith("top") ? height - 26 : 18;
      const x =
        pn.position.endsWith("left")
          ? 48
          : pn.position.endsWith("right")
            ? width - 48 - w
            : width / 2 - w / 2;
      page.drawText(label, { x, y, size: pn.size, font: plain, color: rgb(0.32, 0.36, 0.38) });
    }

    const header = (opts.headerText ?? "").trim();
    if (header) {
      const size = opts.headerSize ?? 8;
      const w = plain.widthOfTextAtSize(header, size);
      page.drawText(header, {
        x: width - 48 - w,
        y: height - 18 - size,
        size,
        font: plain,
        color: rgb(0.42, 0.46, 0.48),
      });
    }

    const footer = (opts.footerText ?? "").trim();
    if (footer) {
      const size = opts.headerSize ?? 8;
      page.drawText(footer, { x: 48, y: 16 + size, size, font: plain, color: rgb(0.42, 0.46, 0.48) });
    }
  });

  return doc.save({ useObjectStreams: true });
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
  return { bytes: await doc.save({ useObjectStreams: true }), fields };
}

// ─── metadata scrubbing ───────────────────────────────────────────────────────

export interface ScrubOptions {
  annotations: boolean;
  javascript: boolean;
  embeddedFiles: boolean;
  thumbnails: boolean;
}

export const IDENTITY_META = {
  title: "",
  author: "",
  subject: "",
  keywords: [] as string[],
  creator: "",
  producer: "",
};

export async function scrubMetadata(bytes: Uint8Array, opts: ScrubOptions): Promise<Uint8Array> {
  const doc = await PDFDocument.load(bytes, LOAD_OPTS);

  doc.setTitle(IDENTITY_META.title);
  doc.setAuthor(IDENTITY_META.author);
  doc.setSubject(IDENTITY_META.subject);
  doc.setKeywords(IDENTITY_META.keywords);
  doc.setCreator(IDENTITY_META.creator);
  doc.setProducer(IDENTITY_META.producer);
  try {
    doc.setCreationDate(new Date(0));
    doc.setModificationDate(new Date(0));
  } catch {
    /* some documents refuse date writes */
  }

  const catalog = doc.catalog;
  for (const key of ["Metadata", "PieceInfo", "StructTreeRoot", "SpiderInfo", "PageMode"]) {
    catalog.delete(PDFName.of(key));
  }

  if (opts.javascript) catalog.delete(PDFName.of("Names"));
  if (opts.embeddedFiles) catalog.delete(PDFName.of("EmbeddedFiles"));

  for (const page of doc.getPages()) {
    if (opts.annotations) page.node.delete(PDFName.of("Annots"));
    if (opts.thumbnails) page.node.delete(PDFName.of("Thumb"));
    page.node.delete(PDFName.of("PieceInfo"));
    page.node.delete(PDFName.of("Metadata"));
  }

  return doc.save({ useObjectStreams: true });
}

// ─── permanent redaction ──────────────────────────────────────────────────────

export interface RedactOptions {
  boxes: Record<number, Rect[]>; // 0-based page index → rectangles in PDF points
  fill: [number, number, number];
  burnLabel?: boolean;
}

/**
 * TRUE redaction. Affected pages are rasterised at 2× screen resolution, the
 * boxes are painted into that raster, and the page is rebuilt as an image-only
 * page inside a brand-new document. The original content stream — including any
 * text operators, vector paths, hidden optional-content layers and annotations
 * underneath the box — ceases to exist in the output.
 */
export async function redactDocument(
  bytes: Uint8Array,
  opts: RedactOptions,
  onProgress?: Progress,
): Promise<{ bytes: Uint8Array; redactedPages: number[] }> {
  const entries = Object.entries(opts.boxes).filter(([, v]) => v.length > 0);
  if (!entries.length) throw new Error("Draw at least one redaction box first.");

  const source = await PDFDocument.load(bytes, LOAD_OPTS);
  const totalPages = source.getPageCount();
  const target = await PDFDocument.create();
  const redactedPages: number[] = [];
  const affected = new Set(entries.map(([k]) => Number(k)));

  const sizes = await getPageSizes(bytes);

  for (let i = 0; i < totalPages; i++) {
    const pct = Math.round(((i + 1) / totalPages) * 94);
    onProgress?.(pct, affected.has(i) ? `Burning redactions on page ${i + 1}` : `Preserving page ${i + 1}`);

    if (!affected.has(i)) {
      const [copied] = await target.copyPages(source, [i]);
      target.addPage(copied);
      continue;
    }

    // 1. Rasterise the page (2× PDF scale ≈ 144 DPI — enough for clinical legibility).
    const scale = 2;
    const canvas = await renderPageToCanvas(bytes, i + 1, scale, undefined, `redact-${Date.now()}`);
    const ctx = canvas.getContext("2d", { alpha: false })!;
    const sx = canvas.width / sizes[i].width;
    const sy = canvas.height / sizes[i].height;

    // 2. Paint opaque boxes over the raster.
    //    Coordinates are screen-space (top-left origin) in PDF points, which is
    //    exactly the space the canvas raster lives in, so the mapping is 1:1.
    for (const box of opts.boxes[i] ?? []) {
      const x = box.x * sx;
      const w = Math.max(2, box.w * sx);
      const y = box.y * sy;
      const h = Math.max(2, box.h * sy);
      ctx.save();
      ctx.fillStyle = `rgb(${opts.fill.map((c) => Math.round(c * 255)).join(",")})`;
      ctx.fillRect(x, y, w, h);
      ctx.restore();
    }

    // 3. Flatten the redaction into the pixels — no vector, no text object.
    const image = await target.embedJpg(dataUrlToBytes(canvas.toDataURL("image/jpeg", 0.94)));
    canvas.width = 0;
    canvas.height = 0;

    const page = target.addPage([sizes[i].width, sizes[i].height]);
    page.drawImage(image, { x: 0, y: 0, width: sizes[i].width, height: sizes[i].height });
    redactedPages.push(i);
  }

  onProgress?.(97, "Serialising redacted packet…");
  return { bytes: await target.save({ useObjectStreams: true }), redactedPages };
}

// ─── annotation burning ───────────────────────────────────────────────────────

export type AnnotationKind = "text" | "check" | "date" | "highlight" | "signature" | "field";

export interface Annotation {
  id: string;
  kind: AnnotationKind;
  pageIndex: number; // 0-based
  // All coordinates are PDF points relative to the page's bottom-left corner.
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

  const grouped = new Map<number, Annotation[]>();
  for (const a of annotations) {
    const list = grouped.get(a.pageIndex) ?? [];
    list.push(a);
    grouped.set(a.pageIndex, list);
  }

  let done = 0;
  for (const [pageIndex, list] of grouped) {
    const page = pages[pageIndex];
    if (!page) continue;
    const { height } = page.getSize();

    for (const a of list) {
      const top = height - a.y; // screen top-left → PDF bottom-left
      switch (a.kind) {
        case "text": {
          const size = a.size ?? 12;
          const lines = wrap(a.text ?? "", a.w, helv, size);
          lines.forEach((line, i) => {
            page.drawText(line, {
              x: a.x,
              y: top - (i + 1) * size * 1.25,
              size,
              font: helv,
              color: hexToRgb(a.color ?? "#111827"),
            });
          });
          break;
        }
        case "date": {
          const size = a.size ?? 11;
          const value = a.text || new Date().toLocaleDateString();
          page.drawText(value, {
            x: a.x,
            y: top - size,
            size,
            font: helvBold,
            color: hexToRgb(a.color ?? "#1e293b"),
          });
          break;
        }
        case "check": {
          const size = Math.min(a.w, a.h) * 0.8;
          page.drawText("✓", {
            x: a.x + a.w * 0.1,
            y: top - size - a.h * 0.15,
            size,
            font: helvBold,
            color: hexToRgb(a.color ?? "#0f766e"),
          });
          break;
        }
        case "highlight": {
          page.drawRectangle({
            x: a.x,
            y: top - a.h,
            width: a.w,
            height: a.h,
            color: hexToRgb(a.color ?? "#fde047"),
            opacity: 0.42,
          });
          break;
        }
        case "signature": {
          if (a.dataUrl) {
            const png = await doc.embedPng(dataUrlToBytes(a.dataUrl));
            page.drawImage(png, { x: a.x, y: top - a.h, width: a.w, height: a.h });
          }
          break;
        }
        case "field": {
          const size = a.size ?? 11;
          page.drawRectangle({
            x: a.x,
            y: top - a.h,
            width: a.w,
            height: a.h,
            borderColor: rgb(0.55, 0.6, 0.62),
            borderWidth: 0.8,
          });
          page.drawText(a.text ?? "", {
            x: a.x + 4,
            y: top - size - 3,
            size,
            font: helv,
            color: rgb(0.1, 0.16, 0.18),
          });
          break;
        }
      }
      done++;
      onProgress?.(Math.round((done / annotations.length) * 100), `Burning annotation ${done} of ${annotations.length}`);
    }
  }

  return doc.save({ useObjectStreams: true });
}

export function hexToRgb(hex: string) {
  const clean = hex.replace("#", "");
  const full = clean.length === 3 ? clean.split("").map((c) => c + c).join("") : clean;
  const num = parseInt(full.slice(0, 6) || "000000", 16);
  return rgb(((num >> 16) & 255) / 255, ((num >> 8) & 255) / 255, (num & 255) / 255);
}
