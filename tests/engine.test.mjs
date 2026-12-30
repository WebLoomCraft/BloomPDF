// Engine tests: the real PDF engine (src/lib/pdfTools.ts) running in Node.
// Page rendering needs a browser, so redaction is given a stand-in rasteriser here; everything
// else — what is copied, what is left in the file, where marks land — is the production code.
// Run: npm test   (= node --test tests/*.test.mjs — a bare directory argument fails on Node 22)
import test, { before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import { PDFDocument, PDFName, PDFRawStream, PDFString, StandardFonts, decodePDFRawStream, degrees } from "@cantoo/pdf-lib";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outDir = path.join(root, "node_modules/.cache/clearpacket-tests");
const N = (s) => PDFName.of(s);
const LOAD = { ignoreEncryption: true, updateMetadata: false };
let engine;

before(async () => {
  fs.mkdirSync(outDir, { recursive: true });
  const stub = path.join(outDir, "pdfjs-stub.mjs");
  fs.writeFileSync(
    stub,
    'const no = () => { throw new Error("page rendering needs a browser"); };\nexport const renderPageToCanvas = no;\nexport const getPageSizes = no;\n',
  );
  const outfile = path.join(outDir, "pdfTools.mjs");
  await build({
    entryPoints: [path.join(root, "src/lib/pdfTools.ts")],
    outfile,
    bundle: true,
    format: "esm",
    platform: "node",
    packages: "external",
    logLevel: "silent",
    plugins: [{ name: "stub-pdfjs", setup: (b) => b.onResolve({ filter: /^\.\/pdfjs$/ }, () => ({ path: stub })) }],
  });
  engine = await import(pathToFileURL(outfile).href + "?t=" + Date.now());
});

// ─── helpers ──────────────────────────────────────────────────────────────────

/** Every object in a saved file as text, with streams decoded — i.e. everything a forensic tool could read. */
async function everything(bytes) {
  const doc = await PDFDocument.load(bytes, LOAD);
  let out = "";
  for (const [ref, obj] of doc.context.enumerateIndirectObjects()) {
    out += `\n${ref.tag} `;
    if (obj instanceof PDFRawStream) {
      out += obj.dict.toString();
      try {
        out += Buffer.from(decodePDFRawStream(obj).decode()).toString("latin1");
      } catch {
        out += Buffer.from(obj.contents).toString("latin1");
      }
    } else out += obj.toString();
  }
  return out;
}
/** pdf-lib hex-encodes drawn text (one byte per character) and document info (UTF-16), so look for every spelling. */
const has = (text, marker) => {
  const upper = text.toUpperCase();
  const hex = Buffer.from(marker, "latin1").toString("hex").toUpperCase();
  const utf16 = hex.replace(/../g, (pair) => "00" + pair);
  return text.includes(marker) || upper.includes(hex) || upper.includes(utf16);
};
const assertGone = (text, ...markers) => markers.forEach((m) => assert.ok(!has(text, m), `"${m}" is still in the file`));
const assertKept = (text, ...markers) => markers.forEach((m) => assert.ok(has(text, m), `"${m}" should have been kept`));

// Smallest structure pdf-lib accepts as a JPEG (it reads the size from the header and embeds the bytes as-is).
const JPEG = () =>
  new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x01, 0x00, 0x01, 0x03, 1, 0x11, 0, 2, 0x11, 1, 3, 0x11, 1, 0xff, 0xd9]);
function fakeRasterizer() {
  const calls = [];
  const fn = async (pageIndex, boxes) => {
    calls.push({ pageIndex, boxes: boxes.length });
    return { jpg: JPEG(), width: 612, height: 792 };
  };
  return { fn, calls };
}

/** Three pages. Page 2 links to page 1, and pages 1 and 2 hold fields of the same form. */
async function linkedDocument() {
  const d = await PDFDocument.create();
  const ctx = d.context;
  const font = await d.embedFont(StandardFonts.Helvetica);
  const [p1, p2, p3] = [d.addPage([612, 792]), d.addPage([612, 792]), d.addPage([612, 792])];
  p1.drawText("SECRET-PAGE-ONE", { x: 50, y: 700, size: 12, font });
  p2.drawText("PUBLIC-PAGE-TWO", { x: 50, y: 700, size: 12, font });
  p3.drawText("PUBLIC-PAGE-THREE", { x: 50, y: 700, size: 12, font });

  const link = ctx.register(ctx.obj({ Type: "Annot", Subtype: "Link", Rect: [50, 600, 200, 620], Dest: [p1.ref, "Fit"] }));
  const parent = ctx.obj({ T: PDFString.of("patient") });
  const parentRef = ctx.register(parent);
  const widget = (page, name, value) =>
    ctx.register(
      ctx.obj({ Type: "Annot", Subtype: "Widget", FT: "Tx", T: PDFString.of(name), V: PDFString.of(value), Rect: [50, 650, 250, 670], P: page.ref, Parent: parentRef }),
    );
  const kid1 = widget(p1, "ssn", "SECRET-FIELD-VALUE");
  const kid2 = widget(p2, "note", "PUBLIC-FIELD-VALUE");
  parent.set(N("Kids"), ctx.obj([kid1, kid2]));
  d.catalog.set(N("AcroForm"), ctx.obj({ Fields: [parentRef] }));
  p1.node.set(N("Annots"), ctx.obj([kid1]));
  p2.node.set(N("Annots"), ctx.obj([link, kid2]));
  p1.node.set(N("Thumb"), ctx.register(ctx.stream("SECRET-THUMBNAIL")));
  return d.save({ useObjectStreams: false });
}

/** Two pages that inherit ONE resource dictionary. Page 1 draws a scan and a logo, page 2 only the logo. */
async function sharedResourcesDocument({ unreadablePage2 = false } = {}) {
  const d = await PDFDocument.create();
  const ctx = d.context;
  const font = await d.embedFont(StandardFonts.Helvetica);
  const [p1, p2] = [d.addPage([612, 792]), d.addPage([612, 792])];
  const form = (text) =>
    ctx.register(ctx.stream(`BT /F1 12 Tf (${text}) Tj ET`, { Type: "XObject", Subtype: "Form", BBox: [0, 0, 300, 50] }));
  const resources = ctx.register(
    ctx.obj({ Font: { F1: font.ref }, XObject: { Scan1: form("SECRET-SHARED-SCAN"), Logo: form("PUBLIC-LOGO") } }),
  );
  d.catalog.Pages().set(N("Resources"), resources);
  p1.node.delete(N("Resources"));
  p2.node.delete(N("Resources"));
  p1.node.set(N("Contents"), ctx.register(ctx.stream("q /Scan1 Do /Logo Do Q")));
  p2.node.set(
    N("Contents"),
    ctx.register(ctx.stream("q /Logo Do Q BT /F1 12 Tf (PUBLIC-PAGE-TWO) Tj ET", unreadablePage2 ? { Filter: "DCTDecode" } : {})),
  );
  return d.save({ useObjectStreams: false });
}

async function documentWithHiddenData() {
  const d = await PDFDocument.create();
  const ctx = d.context;
  const font = await d.embedFont(StandardFonts.Helvetica);
  const page = d.addPage([612, 792]);
  page.drawText("VISIBLE-CONTENT", { x: 50, y: 700, size: 12, font });
  d.setAuthor("SECRET-AUTHOR");
  d.setTitle("SECRET-TITLE");
  d.catalog.set(N("Metadata"), ctx.register(ctx.stream("<x:xmpmeta>SECRET-XMP</x:xmpmeta>", { Type: "Metadata", Subtype: "XML" })));
  page.node.set(N("Thumb"), ctx.register(ctx.stream("SECRET-THUMBNAIL")));
  await d.attach(Buffer.from("SECRET-ATTACHMENT"), "notes.txt", { mimeType: "text/plain" });
  d.addJavaScript("startup", "app.alert('SECRET-SCRIPT');");
  return d.save({ useObjectStreams: false });
}

// ─── redaction ────────────────────────────────────────────────────────────────

test("redaction: nothing from the redacted page survives through a link, a form or a thumbnail", async () => {
  const src = await linkedDocument();
  assertKept(await everything(src), "SECRET-PAGE-ONE", "SECRET-FIELD-VALUE", "SECRET-THUMBNAIL"); // the scan itself works

  const raster = fakeRasterizer();
  const out = await engine.redactDocument(src, { boxes: { 0: [{ x: 40, y: 80, w: 200, h: 20 }] }, fill: [0, 0, 0] }, undefined, raster.fn);
  const text = await everything(out.bytes);

  assertGone(text, "SECRET-PAGE-ONE", "SECRET-FIELD-VALUE", "SECRET-THUMBNAIL");
  assertKept(text, "PUBLIC-PAGE-TWO", "PUBLIC-PAGE-THREE", "PUBLIC-FIELD-VALUE");
  assert.deepEqual(out.redactedPages, [0]);
  assert.deepEqual(out.alsoRasterized, []);
  assert.deepEqual(raster.calls, [{ pageIndex: 0, boxes: 1 }]);
  assert.equal((await PDFDocument.load(out.bytes, LOAD)).getPageCount(), 3);
});

test("redaction: a scan in a shared resource dictionary does not ride along with an untouched page", async () => {
  const src = await sharedResourcesDocument();
  const raster = fakeRasterizer();
  const out = await engine.redactDocument(src, { boxes: { 0: [{ x: 0, y: 0, w: 50, h: 50 }] }, fill: [0, 0, 0] }, undefined, raster.fn);
  const text = await everything(out.bytes);

  assertGone(text, "SECRET-SHARED-SCAN");
  assertKept(text, "PUBLIC-LOGO", "PUBLIC-PAGE-TWO"); // page 2 is still real text, and keeps what it draws
  assert.deepEqual(out.alsoRasterized, []);
});

test("redaction: a page that cannot be proven independent is turned into an image too", async () => {
  const src = await sharedResourcesDocument({ unreadablePage2: true });
  const raster = fakeRasterizer();
  const out = await engine.redactDocument(src, { boxes: { 0: [{ x: 0, y: 0, w: 50, h: 50 }] }, fill: [0, 0, 0] }, undefined, raster.fn);
  const text = await everything(out.bytes);

  assertGone(text, "SECRET-SHARED-SCAN", "PUBLIC-PAGE-TWO");
  assert.deepEqual(out.alsoRasterized, [1]);
  assert.deepEqual(raster.calls.map((c) => c.pageIndex), [0, 1]);
});

// ─── removing pages ───────────────────────────────────────────────────────────

test("organize / merge: removed pages are really gone; rotation adds to the page's own", async () => {
  const src = await linkedDocument();
  const out = await engine.buildFromPages(
    [{ id: "a", bytes: src }],
    [
      { fileId: "a", pageIndex: 2, rotation: 90 },
      { fileId: "a", pageIndex: 1, rotation: 0 },
      { fileId: "a", pageIndex: 1, rotation: 0 },
    ],
  );
  const text = await everything(out);
  assertGone(text, "SECRET-PAGE-ONE", "SECRET-FIELD-VALUE", "SECRET-THUMBNAIL");
  assertKept(text, "PUBLIC-PAGE-TWO", "PUBLIC-PAGE-THREE");
  const doc = await PDFDocument.load(out, LOAD);
  assert.equal(doc.getPageCount(), 3);
  assert.equal(doc.getPage(0).getRotation().angle, 90);

  const rotated = await PDFDocument.load(src, LOAD);
  rotated.getPage(0).setRotation(degrees(90));
  const again = await engine.buildFromPages([{ id: "a", bytes: await rotated.save() }], [{ fileId: "a", pageIndex: 0, rotation: 90 }]);
  assert.equal((await PDFDocument.load(again, LOAD)).getPage(0).getRotation().angle, 180);
});

test("split: every output holds only its own pages", async () => {
  const src = await linkedDocument();
  const parts = await engine.splitDocument(src, "everyN", { ranges: [], everyN: 1, selected: [] });
  assert.equal(parts.length, 3);
  const [a, b, c] = await Promise.all(parts.map((p) => everything(p.bytes)));
  assertKept(a, "SECRET-PAGE-ONE");
  assertGone(a, "PUBLIC-PAGE-TWO", "PUBLIC-PAGE-THREE");
  assertKept(b, "PUBLIC-PAGE-TWO");
  assertGone(b, "SECRET-PAGE-ONE", "SECRET-FIELD-VALUE", "PUBLIC-PAGE-THREE");
  assertKept(c, "PUBLIC-PAGE-THREE");
  assertGone(c, "SECRET-PAGE-ONE", "PUBLIC-PAGE-TWO");

  const ranges = await engine.splitDocument(src, "ranges", { ranges: [[1, 2], [99]], everyN: 1, selected: [] });
  assert.equal(ranges.length, 1);
  assert.equal(ranges[0].name, "pages-2-3.pdf");
  assertGone(await everything(ranges[0].bytes), "SECRET-PAGE-ONE");
});

// ─── hidden data ──────────────────────────────────────────────────────────────

test("metadata scrub deletes the data itself: XMP, document info, thumbnail, attachment, script", async () => {
  const src = await documentWithHiddenData();
  const secrets = ["SECRET-AUTHOR", "SECRET-TITLE", "SECRET-XMP", "SECRET-THUMBNAIL", "SECRET-ATTACHMENT", "SECRET-SCRIPT"];
  assertKept(await everything(src), ...secrets);

  const out = await engine.scrubMetadata(src, { annotations: true, javascript: true, embeddedFiles: true, thumbnails: true });
  const text = await everything(out);
  assertGone(text, ...secrets);
  assertKept(text, "VISIBLE-CONTENT");
});

test("every other save also strips document info, XMP and thumbnails", async () => {
  const src = await documentWithHiddenData();
  const identity = ["SECRET-AUTHOR", "SECRET-TITLE", "SECRET-XMP", "SECRET-THUMBNAIL"];

  const stamped = await engine.stampDocument(src, {
    watermark: { text: "CONFIDENTIAL ✓", opacity: 0.2, size: 48, angle: 45, color: [0, 0, 0], diagonal: true },
    pageNumbers: { position: "bottom-center", startAt: 1, size: 9, format: "Page {n} of {total}" },
    headerText: "Header",
    footerText: "Footer",
  });
  assertGone(await everything(stamped), ...identity);
  assertKept(await everything(stamped), "VISIBLE-CONTENT", "Page 1 of 1");

  const marked = await engine.burnAnnotations(src, [{ id: "1", kind: "highlight", pageIndex: 0, x: 10, y: 10, w: 50, h: 10 }]);
  assertGone(await everything(marked), ...identity);

  const cleaned = await engine.losslessClean(src);
  assertGone(await everything(cleaned), ...identity);
});

// ─── marks ────────────────────────────────────────────────────────────────────

test("marks land where they were placed on a rotated, cropped page; check marks and odd characters save", async () => {
  const d = await PDFDocument.create();
  const page = d.addPage([612, 792]);
  page.setCropBox(10, 20, 400, 600);
  page.setRotation(degrees(90)); // displayed 600 wide × 400 tall
  const src = await d.save({ useObjectStreams: false });

  const out = await engine.burnAnnotations(src, [
    { id: "h", kind: "highlight", pageIndex: 0, x: 30, y: 40, w: 100, h: 20 },
    { id: "c", kind: "check", pageIndex: 0, x: 200, y: 100, w: 20, h: 20 },
    { id: "t", kind: "text", pageIndex: 0, x: 50, y: 200, w: 300, h: 40, text: "Reviewed ✓ naïve → 漢字\ttab", size: 12 },
    { id: "f", kind: "field", pageIndex: 0, x: 50, y: 260, w: 200, h: 24, text: "DOS 01/15/2026" },
    { id: "d", kind: "date", pageIndex: 0, x: 50, y: 300, w: 120, h: 20, text: "01/15/2026" },
  ]);
  const text = await everything(out);
  // Displayed (30,40)-(130,60) on a 90°-rotated page cropped at (10,20) is x 50..70, y 50..150 in page
  // coordinates. pdf-lib draws a rectangle from its top edge downward: move to (50,150), flip y, draw 20 × 100.
  assert.match(text, /1 0 0 1 50 150 cm/, "highlight starts at the right corner");
  assert.match(text, /1 0 0 -1 0 0 cm/, "highlight is drawn downward from that corner");
  assert.match(text, /20 100 l/, "highlight is 20 wide and 100 tall in page coordinates");
  assertKept(text, "DOS 01/15/2026", "01/15/2026");
  assert.equal((await PDFDocument.load(out, LOAD)).getPageCount(), 1);
});

// ─── forms, passwords, text conversion ────────────────────────────────────────

test("flatten removes the form; encrypt produces a locked file; text conversion accepts any characters", async () => {
  const d = await PDFDocument.create();
  const page = d.addPage([612, 792]);
  const field = d.getForm().createTextField("patient.name");
  field.setText("Jordan Alvarez");
  field.addToPage(page, { x: 50, y: 700, width: 200, height: 20 });
  const src = await d.save({ useObjectStreams: false });

  const flat = await engine.flattenForms(src);
  assert.equal(flat.fields, 1);
  assert.equal((await PDFDocument.load(flat.bytes, LOAD)).getForm().getFields().length, 0);

  const locked = await engine.encryptPdf(src, {
    userPassword: "correct horse",
    algorithm: "AES-256",
    permissions: { printing: "highResolution", modifying: false, copying: false, annotating: false, fillingForms: true, contentAccessibility: true, documentAssembly: false },
  });
  const raw = Buffer.from(locked).toString("latin1");
  assert.ok(raw.includes("/Encrypt"), "no security handler in the output");
  assert.ok(!raw.includes("Jordan Alvarez"), "field value readable without the password");

  const pdf = await engine.textToPdf([{ text: "Remittance ✓ — 漢字 ≥ 10", heading: true }, { text: "line one\nline two\twith tab" }], { title: "x" });
  assert.ok((await PDFDocument.load(pdf, LOAD)).getPageCount() >= 1);
});
