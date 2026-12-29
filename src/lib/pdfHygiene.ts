import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFRawStream,
  PDFRef,
  PDFStream,
  decodePDFRawStream,
  type PDFFont,
  type PDFObject,
  type PDFPage,
} from "@cantoo/pdf-lib";

/**
 * Privacy plumbing shared by every tool that writes a PDF.
 *
 * pdf-lib has two behaviours that matter for PHI:
 *   1. It writes every object it holds. Deleting a dictionary key (XMP, a thumbnail, an
 *      attachment) leaves the data in the saved file unless the object itself is removed.
 *   2. Copying a page copies everything that page points at. A link, a shared resource
 *      dictionary or a form-field tree can carry a *different* page's content into the output.
 * The helpers below close both.
 */

const N = (s: string) => PDFName.of(s);
const latin1 = (bytes: Uint8Array) => new TextDecoder("latin1").decode(bytes);

// ─── leftover objects ─────────────────────────────────────────────────────────

/** Delete every object that cannot be reached from the trailer. Returns how many were removed. */
export function pruneUnreachable(doc: PDFDocument): number {
  const ctx = doc.context;
  const info = ctx.trailerInfo as Record<string, PDFObject | undefined>;
  const seen = new Set<string>();
  const stack: (PDFObject | undefined)[] = [info.Root, info.Info, info.Encrypt, info.ID];

  while (stack.length) {
    const o = stack.pop();
    if (!o) continue;
    if (o instanceof PDFRef) {
      if (seen.has(o.tag)) continue;
      seen.add(o.tag);
      stack.push(ctx.lookup(o));
    } else if (o instanceof PDFArray) {
      for (let i = 0; i < o.size(); i++) stack.push(o.get(i));
    } else if (o instanceof PDFDict) {
      for (const [, v] of o.entries()) stack.push(v);
    } else if (o instanceof PDFStream) {
      stack.push(o.dict);
    }
  }

  let removed = 0;
  for (const [ref] of ctx.enumerateIndirectObjects()) {
    if (!seen.has(ref.tag)) {
      ctx.delete(ref);
      removed++;
    }
  }
  return removed;
}

/** Blank the Info dictionary and drop XMP, private application data and page thumbnails. */
export function stripIdentity(doc: PDFDocument): void {
  const ctx = doc.context;
  (ctx.trailerInfo as Record<string, PDFObject | undefined>).Info = ctx.register(ctx.obj({}));
  for (const key of ["Metadata", "PieceInfo"]) doc.catalog.delete(N(key));
  for (const page of doc.getPages()) {
    for (const key of ["Metadata", "PieceInfo", "Thumb"]) page.node.delete(N(key));
  }
}

/** The one way a document is written: identity stripped, leftovers removed, then saved. */
export async function finalize(doc: PDFDocument, opts: { objectStreams?: boolean } = {}): Promise<Uint8Array> {
  stripIdentity(doc);
  await doc.flush();
  pruneUnreachable(doc);
  return doc.save({ useObjectStreams: opts.objectStreams ?? true });
}

// ─── keeping dropped pages out of the output ──────────────────────────────────

/** Resource kinds that carry drawable content (images, form XObjects, tiling patterns). */
const CONTENT_KINDS = ["XObject", "Pattern"];
const NAME_TOKEN = /\/([^\s/[\]<>(){}%]*)/g;

function streamText(stream: PDFObject | undefined): string | null {
  try {
    if (stream instanceof PDFRawStream) return latin1(decodePDFRawStream(stream).decode());
    const s = stream as unknown as { getUnencodedContents?: () => Uint8Array } | undefined;
    if (s && typeof s.getUnencodedContents === "function") return latin1(s.getUnencodedContents());
  } catch {
    /* unsupported or damaged filter */
  }
  return null;
}

function contentResources(page: PDFPage): { kind: string; name: PDFName; tag: string }[] {
  const out: { kind: string; name: PDFName; tag: string }[] = [];
  const res = page.node.Resources();
  if (!res) return out;
  for (const kind of CONTENT_KINDS) {
    const sub = res.lookup(N(kind));
    if (!(sub instanceof PDFDict)) continue;
    for (const [name, value] of sub.entries()) {
      if (value instanceof PDFRef) out.push({ kind, name, tag: value.tag });
    }
  }
  return out;
}

/** Resource names a page actually draws with. `null` means its content could not be read. */
function usedNames(page: PDFPage): Set<PDFName> | null {
  const ctx = page.doc.context;
  const used = new Set<PDFName>();
  const scan = (text: string) => {
    NAME_TOKEN.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = NAME_TOKEN.exec(text)) !== null) {
      try {
        used.add(PDFName.of(m[1]));
      } catch {
        /* not a valid name */
      }
    }
  };

  const contents = page.node.Contents();
  if (contents) {
    const parts: (PDFObject | undefined)[] =
      contents instanceof PDFArray
        ? Array.from({ length: contents.size() }, (_, i) => ctx.lookup(contents.get(i)))
        : [contents];
    for (const part of parts) {
      const text = streamText(part);
      if (text === null) return null;
      scan(text);
    }
  }

  // A form XObject without its own /Resources draws with the page's, so its names count too.
  const xobjects = page.node.Resources()?.lookup(N("XObject"));
  if (xobjects instanceof PDFDict) {
    const done = new Set<PDFName>();
    let grew = true;
    while (grew) {
      grew = false;
      for (const [name] of xobjects.entries()) {
        if (done.has(name) || !used.has(name)) continue;
        done.add(name);
        const stream = xobjects.lookup(name);
        if (!(stream instanceof PDFStream)) continue;
        if (stream.dict.lookup(N("Subtype")) !== N("Form") || stream.dict.has(N("Resources"))) continue;
        const text = streamText(stream);
        if (text === null) return null;
        const before = used.size;
        scan(text);
        if (used.size > before) grew = true;
      }
    }
  }
  return used;
}

export interface Isolation {
  /** Kept pages that share content with a dropped page and could not be proven independent. */
  unsafe: number[];
  /** Put the source document back exactly as it was. */
  restore: () => void;
}

/**
 * Prepare `doc` so that copying the pages in `keep` cannot carry anything from the other pages.
 *   - dropped pages become empty shells (a link to one then copies nothing);
 *   - kept pages lose resources they share with dropped pages but do not draw;
 *   - kept pages lose thumbnails, private data and their link into the form-field tree.
 * The document is modified in place; call `restore()` to reuse it for another selection.
 */
export function isolatePages(doc: PDFDocument, keep: Set<number>): Isolation {
  const ctx = doc.context;
  const pages = doc.getPages();
  const undo: (() => void)[] = [];
  const snapshot = (dict: PDFDict) => {
    const saved = dict.entries().slice();
    undo.push(() => {
      for (const key of dict.keys()) dict.delete(key);
      for (const [key, value] of saved) dict.set(key, value);
    });
  };

  const tainted = new Set<string>();
  pages.forEach((page, i) => {
    if (!keep.has(i)) for (const r of contentResources(page)) tainted.add(r.tag);
  });

  const unsafe: number[] = [];
  pages.forEach((page, i) => {
    if (!keep.has(i)) return;
    const node = page.node;
    snapshot(node);
    for (const key of ["Thumb", "PieceInfo", "Metadata", "AA", "B"]) node.delete(N(key));

    const annots = node.Annots();
    if (annots) {
      for (let a = 0; a < annots.size(); a++) {
        const annot = annots.lookup(a);
        if (annot instanceof PDFDict && annot.has(N("Parent"))) {
          snapshot(annot);
          annot.delete(N("Parent"));
        }
      }
    }

    const shared = contentResources(page).filter((r) => tainted.has(r.tag));
    if (!shared.length) return;
    const used = usedNames(page);
    if (!used) {
      unsafe.push(i);
      return;
    }
    const drop = shared.filter((r) => !used.has(r.name));
    if (!drop.length) return;

    const resources = node.Resources()!;
    const copy = resources.clone(ctx);
    for (const kind of CONTENT_KINDS) {
      const sub = resources.lookup(N(kind));
      if (!(sub instanceof PDFDict)) continue;
      const subCopy = sub.clone(ctx);
      for (const r of drop) if (r.kind === kind) subCopy.delete(r.name);
      copy.set(N(kind), subCopy);
    }
    node.set(N("Resources"), copy);
  });

  const shellKeys = new Set(["/Type", "/Parent", "/MediaBox", "/CropBox", "/Rotate"]);
  pages.forEach((page, i) => {
    if (keep.has(i)) return;
    const node = page.node;
    snapshot(node);
    for (const key of node.keys()) if (!shellKeys.has(key.toString())) node.delete(key);
    // An explicit empty dictionary stops the copy from pulling inherited resources back in.
    node.set(N("Resources"), ctx.obj({}));
  });

  return {
    unsafe,
    restore: () => {
      for (let i = undo.length - 1; i >= 0; i--) undo[i]();
    },
  };
}

// ─── placing marks on rotated / cropped pages ─────────────────────────────────

export interface PageFrame {
  /** Page rotation in degrees: 0, 90, 180 or 270. Text drawn with this rotation appears upright. */
  rotation: number;
  /** Size of the page as displayed. */
  width: number;
  height: number;
  /** Displayed position (origin top-left, y down) → the page's own coordinates. */
  point: (sx: number, sy: number) => { x: number; y: number };
  rect: (sx: number, sy: number, w: number, h: number) => { x: number; y: number; width: number; height: number };
}

export function pageFrame(page: PDFPage): PageFrame {
  const angle = ((page.getRotation().angle % 360) + 360) % 360;
  const rotation = angle === 90 || angle === 180 || angle === 270 ? angle : 0;
  const box = page.getCropBox();
  const x0 = Math.min(box.x, box.x + box.width);
  const x1 = Math.max(box.x, box.x + box.width);
  const y0 = Math.min(box.y, box.y + box.height);
  const y1 = Math.max(box.y, box.y + box.height);
  const sideways = rotation === 90 || rotation === 270;

  const point = (sx: number, sy: number) =>
    rotation === 90
      ? { x: x0 + sy, y: y0 + sx }
      : rotation === 180
        ? { x: x1 - sx, y: y0 + sy }
        : rotation === 270
          ? { x: x1 - sy, y: y1 - sx }
          : { x: x0 + sx, y: y1 - sy };

  const rect = (sx: number, sy: number, w: number, h: number) => {
    const a = point(sx, sy);
    const b = point(sx + w, sy + h);
    return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y) };
  };

  return {
    rotation,
    width: sideways ? y1 - y0 : x1 - x0,
    height: sideways ? x1 - x0 : y1 - y0,
    point,
    rect,
  };
}

// ─── text the standard fonts cannot draw ──────────────────────────────────────

const charsets = new WeakMap<PDFFont, Set<number>>();

/** Replace characters the font cannot draw, so one stray symbol can never abort a save. */
export function encodable(font: PDFFont, text: string): string {
  let set = charsets.get(font);
  if (!set) {
    set = new Set(font.getCharacterSet());
    charsets.set(font, set);
  }
  let out = "";
  for (const ch of Array.from(text)) {
    const cp = ch.codePointAt(0) ?? 0;
    if (ch === "\n") out += ch;
    else if (ch === "\r") continue;
    else if (cp < 32 || cp === 127) out += " ";
    else out += set.has(cp) ? ch : "?";
  }
  return out;
}
