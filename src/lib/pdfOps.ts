// PDF changes that work on the file's structure. Runs inside a web worker (see ops.worker.ts).
import {
  BlendMode, LineCapStyle, PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFObject, PDFPage, PDFRawStream, PDFRef, PDFStream,
  StandardFonts, concatTransformationMatrix, decodePDFRawStream, degrees, drawObject, popGraphicsState, pushGraphicsState, rgb,
} from 'pdf-lib';
import type { PDFFont } from 'pdf-lib';
import createQpdf from '@neslinesli93/qpdf-wasm';
import qpdfWasm from '@neslinesli93/qpdf-wasm/dist/qpdf.wasm?url';
import type { ImageInput, Mark, PageImage, PageItem, StampOptions } from './types';

const N = (name: string) => PDFName.of(name);

/** Shown to the user as is. */
export class UserError extends Error {}

// ---------- qpdf: passwords and damaged files ----------

async function qpdf(bytes: Uint8Array, before: string[], after: string[] = []): Promise<{ code: number; out: Uint8Array | null }> {
  // qpdf insists on fetching its code. In the app that code is bundled, so hand it over without a request.
  const realFetch = globalThis.fetch;
  if (qpdfWasm.startsWith('data:')) {
    const code = Uint8Array.from(atob(qpdfWasm.slice(qpdfWasm.indexOf(',') + 1)), c => c.charCodeAt(0));
    globalThis.fetch = async () => new Response(code, { headers: { 'Content-Type': 'application/wasm' } });
  }
  let q: any;
  try {
    q = await (createQpdf as any)({ locateFile: () => (qpdfWasm.startsWith('data:') ? 'qpdf.wasm' : qpdfWasm), noInitialRun: true });
  } finally { globalThis.fetch = realFetch; }
  q.FS.writeFile('/in.pdf', bytes);
  const code: number = q.callMain([...before, '/in.pdf', ...after, '/out.pdf']);
  // 0 = fine, 3 = finished with warnings
  return { code, out: code === 0 || code === 3 ? q.FS.readFile('/out.pdf') : null };
}

export async function unlock(bytes: Uint8Array, password: string) {
  const { out } = await qpdf(bytes, [`--password=${password}`, '--decrypt']);
  if (!out) throw new UserError('That password did not open the file. Check it and try again.');
  return out;
}

export async function lock(bytes: Uint8Array, password: string) {
  const { out } = await qpdf(bytes, [], ['--encrypt', `--user-password=${password}`, `--owner-password=${password}`, '--bits=256', '--']);
  if (!out) throw new UserError('The password could not be added to this file.');
  return out;
}

// Large files: pdf-lib copies every stream when reading and again when moving pages between files.
// Stream contents are never modified in place here, so sharing them instead saves the file's size in memory each time.
PDFRawStream.prototype.clone = function (this: PDFRawStream, context) { return PDFRawStream.of(this.dict.clone(context), this.contents); };

async function load(bytes: Uint8Array): Promise<PDFDocument> {
  bytes.slice = bytes.subarray as typeof bytes.slice;
  try {
    const doc = await PDFDocument.load(bytes, { updateMetadata: false, parseSpeed: Infinity });
    if (doc.getPageCount() > 0) return doc;
  } catch { /* encrypted without an open password, or damaged: qpdf can usually handle both */ }
  const { out } = await qpdf(bytes, ['--decrypt']);
  if (!out) throw new UserError('This PDF is damaged and could not be read.');
  return PDFDocument.load(out, { updateMetadata: false, parseSpeed: Infinity });
}

// ---------- clean-up on every save ----------

/** Removes author, dates, XMP, attachments, scripts, thumbnails, hidden comments, and anything no longer in use. */
async function finish(doc: PDFDocument): Promise<Uint8Array | Blob> {
  await doc.flush();
  const { context, catalog } = doc;
  for (const key of ['OpenAction', 'AA', 'Collection']) catalog.delete(N(key));
  const names = catalog.lookupMaybe(N('Names'), PDFDict);
  names?.delete(N('EmbeddedFiles'));
  names?.delete(N('JavaScript'));
  for (const page of doc.getPages()) {
    page.node.delete(N('Thumb'));
    page.node.delete(N('AA'));
    const annots = page.node.lookupMaybe(N('Annots'), PDFArray);
    if (!annots) continue;
    for (let i = annots.size() - 1; i >= 0; i--) {
      const a = annots.lookup(i);
      if (!(a instanceof PDFDict)) { annots.remove(i); continue; }
      const type = a.lookup(N('Subtype'));
      const hidden = ((a.lookupMaybe(N('F'), PDFNumber)?.asNumber() ?? 0) & 2) !== 0;
      if ((hidden && type !== N('Widget')) || type === N('FileAttachment')) annots.remove(i);
    }
  }
  for (const [, obj] of context.enumerateIndirectObjects()) {
    const dict = obj instanceof PDFStream ? obj.dict : obj instanceof PDFDict ? obj : null;
    if (dict) for (const key of ['Metadata', 'PieceInfo', 'LastModified', 'AF']) dict.delete(N(key));
  }
  context.trailerInfo.Info = undefined;
  context.trailerInfo.ID = undefined;

  // Without this, removed objects (old revisions, metadata, deleted pages) would still be written to the file.
  const live = new Set<PDFRef>();
  const stack: (PDFObject | undefined)[] = [context.trailerInfo.Root];
  while (stack.length) {
    const obj = stack.pop();
    if (obj instanceof PDFRef) {
      if (live.has(obj)) continue;
      live.add(obj);
      stack.push(context.lookup(obj));
    } else if (obj instanceof PDFDict) for (const v of obj.values()) stack.push(v);
    else if (obj instanceof PDFArray) for (const v of obj.asArray()) stack.push(v);
    else if (obj instanceof PDFStream) stack.push(obj.dict);
  }
  for (const [ref] of context.enumerateIndirectObjects()) if (!live.has(ref)) context.delete(ref);
  let bulk = 0;
  for (const [, obj] of context.enumerateIndirectObjects()) if (obj instanceof PDFRawStream) bulk += obj.contents.length;
  if (bulk >= limits.writeInPieces) return writeInPieces(doc);
  return doc.save({ useObjectStreams: true, updateFieldAppearances: false, addDefaultPage: false, objectsPerTick: Infinity });
}

export const limits = { writeInPieces: 64 * 1024 * 1024 };

/** Writes a large file as a Blob made of parts, because saving it the usual way needs a second copy of it in memory. */
function writeInPieces({ context }: PDFDocument): Blob {
  const encoder = new TextEncoder();
  const parts: BlobPart[] = [];
  let position = 0;
  const put = (data: string | Uint8Array) => {
    const b = typeof data === 'string' ? encoder.encode(data) : data;
    parts.push(b as BlobPart);
    position += b.length;
  };
  const bytesOf = (obj: PDFObject) => { const b = new Uint8Array(obj.sizeInBytes()); obj.copyBytesInto(b, 0); return b; };
  const offsets = new Map<number, [number, number]>();
  put('%PDF-1.7\n');
  put(new Uint8Array([37, 226, 227, 207, 211, 10])); // marks the file as binary
  for (const [ref, obj] of context.enumerateIndirectObjects()) {
    offsets.set(ref.objectNumber, [position, ref.generationNumber]);
    put(`${ref.objectNumber} ${ref.generationNumber} obj\n`);
    if (obj instanceof PDFRawStream) {
      obj.updateDict();
      put(bytesOf(obj.dict));
      put('\nstream\n');
      put(obj.contents);
      put('\nendstream');
    } else put(bytesOf(obj));
    put('\nendobj\n');
  }
  const start = position;
  const count = context.largestObjectNumber + 1;
  const row = (n: number, gen: number, kind: string) => `${String(n).padStart(10, '0')} ${String(gen).padStart(5, '0')} ${kind} \n`;
  let table = `xref\n0 ${count}\n${row(0, 65535, 'f')}`;
  for (let i = 1; i < count; i++) { const at = offsets.get(i); table += at ? row(at[0], at[1], 'n') : row(0, 65535, 'f'); }
  put(`${table}trailer\n<< /Size ${count} /Root ${context.trailerInfo.Root} >>\nstartxref\n${start}\n%%EOF\n`);
  return new Blob(parts, { type: 'application/pdf' });
}

// ---------- drawing helpers ----------

/** Gives a page its own content and annotation lists, so drawing on it cannot change a duplicate of it. */
function isolate(page: PDFPage) {
  for (const key of ['Contents', 'Annots']) {
    const raw = page.node.get(N(key));
    const value = raw instanceof PDFRef ? page.doc.context.lookup(raw) : undefined;
    if (value instanceof PDFArray) page.node.set(N(key), value.clone());
  }
}

/**
 * Draws in "as displayed" coordinates: origin at the bottom-left corner the reader sees,
 * whatever the page's rotation or crop box.
 */
function onDisplay(page: PDFPage, draw: (w: number, h: number) => void) {
  isolate(page);
  const { x, y, width, height } = page.getCropBox();
  const angle = ((page.getRotation().angle % 360) + 360) % 360;
  const m: Record<number, [number, number, number, number, number, number]> = {
    0: [1, 0, 0, 1, x, y],
    90: [0, 1, -1, 0, x + width, y],
    180: [-1, 0, 0, -1, x + width, y + height],
    270: [0, -1, 1, 0, x, y + height],
  };
  const sideways = angle === 90 || angle === 270;
  page.pushOperators(pushGraphicsState(), concatTransformationMatrix(...(m[angle] ?? m[0])));
  draw(sideways ? height : width, sideways ? width : height);
  page.pushOperators(popGraphicsState());
}

const color = (hex: string) => {
  const n = parseInt(hex.slice(1), 16);
  return rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255);
};

function checkText(font: PDFFont, text: string) {
  try { font.encodeText(text); } catch {
    throw new UserError('That text has characters the built-in font cannot print, such as emoji or non-Latin letters. Remove them and try again.');
  }
}

// ---------- edit ----------

export async function applyMarks(bytes: Uint8Array, marks: Mark[]) {
  const doc = await load(bytes);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const pages = doc.getPages();
  const images = new Map<string, Awaited<ReturnType<PDFDocument['embedPng']>>>();
  for (const m of marks) {
    if (m.kind === 'image' && m.image && !images.has(m.image)) images.set(m.image, await doc.embedPng(m.image));
  }
  for (const index of new Set(marks.map(m => m.page))) {
    const page = pages[index];
    onDisplay(page, (w, h) => {
      for (const m of marks.filter(x => x.page === index)) {
        const u = w / m.pageW; // screen units to page units
        const [x, top, mw, mh] = [m.x * u, h - m.y * u, m.w * u, m.h * u];
        const line = (x1: number, y1: number, x2: number, y2: number) => page.drawLine({
          start: { x: x + x1 * mw, y: top - y1 * mh }, end: { x: x + x2 * mw, y: top - y2 * mh },
          thickness: Math.max(1, mw * 0.11), color: color(m.color), lineCap: LineCapStyle.Round,
        });
        if (m.kind === 'text') {
          const size = m.size * u;
          m.text.split('\n').forEach((t, i) => page.drawText(t, { x, y: top - (0.947 + i * 1.2) * size, size, font, color: color(m.color) }));
        } else if (m.kind === 'check') { line(0.1, 0.55, 0.38, 0.85); line(0.38, 0.85, 0.9, 0.15); }
        else if (m.kind === 'cross') { line(0.12, 0.12, 0.88, 0.88); line(0.88, 0.12, 0.12, 0.88); }
        else if (m.kind === 'highlight') page.drawRectangle({ x, y: top - mh, width: mw, height: mh, color: color(m.color), blendMode: BlendMode.Multiply });
        else if (m.kind === 'cover') page.drawRectangle({ x, y: top - mh, width: mw, height: mh, color: rgb(1, 1, 1) });
        else if (m.kind === 'ink') {
          const d = m.points.map(([px, py], i) => `${i ? 'L' : 'M'}${((m.x + px) * u).toFixed(2)},${((m.y + py) * u).toFixed(2)}`).join(' ');
          page.drawSvgPath(d, { x: 0, y: h, borderColor: color(m.color), borderWidth: m.size * u, borderLineCap: LineCapStyle.Round });
        } else if (m.kind === 'image') page.drawImage(images.get(m.image)!, { x, y: top - mh, width: mw, height: mh });
      }
    });
  }
  return finish(doc);
}

export async function stamp(bytes: Uint8Array, o: StampOptions) {
  const doc = await load(bytes);
  const font = await doc.embedFont(o.kind === 'watermark' ? StandardFonts.HelveticaBold : StandardFonts.Helvetica);
  const pages = doc.getPages();
  const fill = (t: string, i: number) => t.replace(/\{n\}/g, String(i + 1)).replace(/\{total\}/g, String(pages.length));
  for (const t of o.kind === 'headerFooter' ? [o.header, o.footer] : [o.text]) checkText(font, t);
  const ink = rgb(0.2, 0.25, 0.27);
  pages.forEach((page, i) => onDisplay(page, (w, h) => {
    if (o.kind === 'watermark') {
      const angle = Math.atan2(h, w);
      const unit = font.widthOfTextAtSize(o.text, 1);
      const size = Math.min(140, (Math.hypot(w, h) * 0.68) / unit);
      const [half, cap] = [(unit * size) / 2, size * 0.36];
      page.drawText(o.text, {
        x: w / 2 - half * Math.cos(angle) + cap * Math.sin(angle),
        y: h / 2 - half * Math.sin(angle) - cap * Math.cos(angle),
        size, font, color: color(o.color), opacity: o.opacity, rotate: degrees((angle * 180) / Math.PI),
      });
      return;
    }
    const size = 9;
    const put = (text: string, align: 'left' | 'center' | 'right', y: number) => {
      const tw = font.widthOfTextAtSize(text, size);
      page.drawText(text, { x: align === 'left' ? 36 : align === 'right' ? w - 36 - tw : (w - tw) / 2, y, size, font, color: ink });
    };
    if (o.kind === 'numbers') {
      const [edge, align] = o.position.split('-') as ['top' | 'bottom', 'left' | 'center' | 'right'];
      put(fill(o.text, i), align, edge === 'top' ? h - 26 : 20);
    } else {
      if (o.header) put(fill(o.header, i), 'left', h - 26);
      if (o.footer) put(fill(o.footer, i), 'left', 20);
    }
  }));
  return finish(doc);
}

// ---------- forms ----------

const matrixOf = (dict: PDFDict, key: string, fallback: number[]) => {
  const a = dict.lookupMaybe(N(key), PDFArray);
  return a ? a.asArray().map((_, i) => a.lookup(i, PDFNumber).asNumber()) : fallback;
};

/** Paints form fields (and optionally comments) into the page and removes the interactive parts. */
function flattenAnnots(doc: PDFDocument, includeComments: boolean) {
  const acro = doc.catalog.lookupMaybe(N('AcroForm'), PDFDict);
  const defaults = acro?.get(N('DR'));
  let fields = 0;
  if (acro) {
    // Draws the text of fields that were filled in without a stored appearance.
    try { doc.getForm().updateFieldAppearances(); } catch { /* keep the appearances already in the file */ }
  }
  let painted = 0;
  for (const page of doc.getPages()) {
    isolate(page);
    const annots = page.node.lookupMaybe(N('Annots'), PDFArray);
    if (!annots) continue;
    for (let i = 0; i < annots.size();) {
      const a = annots.lookup(i);
      const type = a instanceof PDFDict ? a.lookup(N('Subtype')) : undefined;
      const isField = type === N('Widget');
      if (!(a instanceof PDFDict) || (!isField && (!includeComments || type === N('Link')))) { i++; continue; }
      annots.remove(i);
      if (isField) fields++;
      const flags = a.lookupMaybe(N('F'), PDFNumber)?.asNumber() ?? 0;
      if (flags & 2 || flags & 32 || type === N('Popup')) continue; // hidden or not shown on screen
      let normal = a.lookupMaybe(N('AP'), PDFDict)?.get(N('N'));
      let look = normal instanceof PDFRef ? doc.context.lookup(normal) : normal;
      if (look instanceof PDFDict) { // one appearance per state, as in checkboxes
        const state = a.lookup(N('AS'));
        normal = state instanceof PDFName ? look.get(state) : undefined;
        look = normal instanceof PDFRef ? doc.context.lookup(normal) : normal;
      }
      if (!(look instanceof PDFStream) || !(normal instanceof PDFRef)) continue;
      const rect = matrixOf(a, 'Rect', [0, 0, 0, 0]);
      const box = matrixOf(look.dict, 'BBox', [0, 0, 1, 1]);
      const [ma, mb, mc, md, me, mf] = matrixOf(look.dict, 'Matrix', [1, 0, 0, 1, 0, 0]);
      const corners = [[box[0], box[1]], [box[2], box[1]], [box[0], box[3]], [box[2], box[3]]].map(([x, y]) => [ma * x + mc * y + me, mb * x + md * y + mf]);
      const [left, right] = [Math.min(...corners.map(c => c[0])), Math.max(...corners.map(c => c[0]))];
      const [bottom, top] = [Math.min(...corners.map(c => c[1])), Math.max(...corners.map(c => c[1]))];
      if (right - left === 0 || top - bottom === 0) continue;
      const sx = Math.abs(rect[2] - rect[0]) / (right - left);
      const sy = Math.abs(rect[3] - rect[1]) / (top - bottom);
      look.dict.set(N('Type'), N('XObject'));
      look.dict.set(N('Subtype'), N('Form'));
      if (!look.dict.has(N('Resources')) && defaults) look.dict.set(N('Resources'), defaults);
      const name = page.node.newXObject('Flat', normal);
      page.pushOperators(
        pushGraphicsState(),
        concatTransformationMatrix(sx, 0, 0, sy, Math.min(rect[0], rect[2]) - left * sx, Math.min(rect[1], rect[3]) - bottom * sy),
        drawObject(name), popGraphicsState(),
      );
      painted++;
    }
  }
  doc.catalog.delete(N('AcroForm'));
  return { fields, painted };
}

export async function flatten(bytes: Uint8Array) {
  const doc = await load(bytes);
  const { fields, painted } = flattenAnnots(doc, true);
  return { fields, comments: Math.max(0, painted - fields), bytes: await finish(doc) };
}

export async function inspect(bytes: Uint8Array) {
  const doc = await load(bytes);
  let fields = 0;
  let comments = 0;
  for (const page of doc.getPages()) {
    const annots = page.node.lookupMaybe(N('Annots'), PDFArray);
    for (let i = 0; i < (annots?.size() ?? 0); i++) {
      const a = annots!.lookup(i);
      const type = a instanceof PDFDict ? a.lookup(N('Subtype')) : null;
      if (type === N('Widget')) fields++;
      else if (type && type !== N('Link') && type !== N('Popup')) comments++;
    }
  }
  const text = (f: () => string | undefined) => { try { return f() || ''; } catch { return ''; } };
  return { fields, comments, title: text(() => doc.getTitle()), author: text(() => doc.getAuthor()), creator: text(() => doc.getCreator()) };
}

// ---------- moving pages between files ----------

/**
 * Prepares a file for page copying. Links, form fields and shared resources can point at other pages, and copying
 * would carry those pages along unseen, including pages that were deleted or redacted.
 */
function detachPages(doc: PDFDocument, keep: number[]) {
  flattenAnnots(doc, false);
  const { context } = doc;
  const done = new Set<PDFDict>();

  const prune = (holder: PDFDict, content: string, resources: PDFDict | undefined) => {
    const all = resources?.lookupMaybe(N('XObject'), PDFDict);
    if (!resources || !all) return;
    const used = new Set([...content.matchAll(/\/([^\s/[\]()<>{}%]+)\s*Do\b/g)].map(m => PDFName.of(m[1])));
    const kept = PDFDict.withContext(context);
    for (const [name, value] of all.entries()) {
      if (!used.has(name)) continue;
      kept.set(name, value);
      const form = context.lookup(value);
      if (form instanceof PDFRawStream && form.dict.lookup(N('Subtype')) === N('Form') && !done.has(form.dict)) {
        done.add(form.dict);
        prune(form.dict, streamText(form), form.dict.lookupMaybe(N('Resources'), PDFDict));
      }
    }
    const own = resources.clone();
    own.set(N('XObject'), kept);
    holder.set(N('Resources'), own);
  };

  const pages = doc.getPages();
  for (const index of new Set(keep)) {
    const { node } = pages[index];
    for (const key of ['B', 'StructParents', 'AA', 'PZ', 'Tabs']) node.delete(N(key));
    const annots = node.lookupMaybe(N('Annots'), PDFArray);
    for (let i = (annots?.size() ?? 0) - 1; i >= 0; i--) {
      const a = annots!.lookup(i);
      if (!(a instanceof PDFDict)) { annots!.remove(i); continue; }
      const action = a.lookupMaybe(N('A'), PDFDict);
      const isWebLink = action?.lookup(N('S')) === N('URI') && !action.has(N('Next'));
      if (a.lookup(N('Subtype')) === N('Popup') || (a.lookup(N('Subtype')) === N('Link') && !isWebLink)) { annots!.remove(i); continue; }
      for (const key of ['P', 'Parent', 'Popup', 'IRT', 'Dest', 'AA', 'StructParent']) a.delete(N(key));
      if (!isWebLink) a.delete(N('A'));
    }
    const raw = node.lookup(N('Contents'));
    const streams = raw instanceof PDFArray ? raw.asArray().map(r => context.lookup(r)) : [raw];
    const content = streams.filter((s): s is PDFStream => s instanceof PDFStream).map(streamText).join('\n');
    prune(node, content, node.Resources());
  }
}

function streamText(stream: PDFStream) {
  const bytes = stream instanceof PDFRawStream ? decodePDFRawStream(stream).decode() : (stream as any).getUnencodedContents() as Uint8Array;
  let s = '';
  for (let i = 0; i < bytes.length; i += 32768) s += String.fromCharCode(...bytes.subarray(i, i + 32768));
  return s;
}

async function copyInto(out: PDFDocument, src: PDFDocument, items: PageItem[]) {
  const pages = await out.copyPages(src, items.map(i => i.index));
  pages.forEach((page, i) => {
    if (items[i].rotate) page.setRotation(degrees((page.getRotation().angle + items[i].rotate) % 360));
    out.addPage(page);
  });
}

export async function pickPages(bytes: Uint8Array, groups: PageItem[][]) {
  const src = await load(bytes);
  detachPages(src, groups.flat().map(i => i.index));
  const results: (Uint8Array | Blob)[] = [];
  for (const items of groups) {
    const out = await PDFDocument.create({ updateMetadata: false });
    await copyInto(out, src, items);
    results.push(await finish(out));
  }
  return results;
}

export async function merge(files: Blob[]) {
  const out = await PDFDocument.create({ updateMetadata: false });
  for (const file of files) {
    const src = await load(new Uint8Array(await file.arrayBuffer()));
    const all = src.getPageIndices();
    detachPages(src, all);
    await copyInto(out, src, all.map(index => ({ index, rotate: 0 })));
  }
  return finish(out);
}

// ---------- pages made of pictures ----------

async function addImagePage(out: PDFDocument, p: PageImage) {
  const img = await out.embedJpg(p.jpeg);
  out.addPage([p.w, p.h]).drawImage(img, { x: 0, y: 0, width: p.w, height: p.h });
}

/** Rebuilds the file with some pages swapped for pictures. Nothing from the swapped pages is copied. */
export async function replacePages(bytes: Uint8Array, replaced: { index: number; image: PageImage }[]) {
  const src = await load(bytes);
  const swap = new Map(replaced.map(r => [r.index, r.image]));
  const keep = src.getPageIndices().filter(i => !swap.has(i));
  detachPages(src, keep);
  const out = await PDFDocument.create({ updateMetadata: false });
  const copies = await out.copyPages(src, keep);
  for (const i of src.getPageIndices()) {
    const image = swap.get(i);
    if (image) await addImagePage(out, image);
    else out.addPage(copies[keep.indexOf(i)]);
  }
  return finish(out);
}

export async function fromPageImages(pages: PageImage[]) {
  const out = await PDFDocument.create({ updateMetadata: false });
  for (const p of pages) await addImagePage(out, p);
  return finish(out);
}

export async function tidy(bytes: Uint8Array) { return finish(await load(bytes)); }

export async function imagesToPdf(images: ImageInput[], o: { orientation: 'auto' | 'portrait' | 'landscape'; margin: number }) {
  const out = await PDFDocument.create({ updateMetadata: false });
  for (const { bytes, png } of images) {
    const img = png ? await out.embedPng(bytes) : await out.embedJpg(bytes);
    const tall = o.orientation === 'auto' ? img.height >= img.width : o.orientation === 'portrait';
    const [w, h] = tall ? [612, 792] : [792, 612]; // US Letter
    const k = Math.min((w - o.margin * 2) / img.width, (h - o.margin * 2) / img.height);
    out.addPage([w, h]).drawImage(img, { x: (w - img.width * k) / 2, y: (h - img.height * k) / 2, width: img.width * k, height: img.height * k });
  }
  return finish(out);
}
