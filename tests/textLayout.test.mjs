// Text-layer geometry tests: where "Auto-detect PHI" and "Find & redact" put their boxes.
// Real PDFs are written with pdf-lib, read back with the real pdf.js (legacy Node build), and the
// production mapping code (src/lib/textLayout.ts) turns the text items into display-space boxes.
// Run: npm test
import test, { before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import { PDFDocument, StandardFonts, degrees } from "@cantoo/pdf-lib";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outDir = path.join(root, "node_modules/.cache/clearpacket-tests");
let tl;
let pdfjs;

before(async () => {
  fs.mkdirSync(outDir, { recursive: true });
  const stub = path.join(outDir, "pdfjs-layout-stub.mjs");
  fs.writeFileSync(stub, 'export const getPdfDoc = () => { throw new Error("not used in tests"); };\n');
  const outfile = path.join(outDir, "textLayout.mjs");
  await build({
    entryPoints: [path.join(root, "src/lib/textLayout.ts")],
    outfile,
    bundle: true,
    format: "esm",
    platform: "node",
    packages: "external",
    logLevel: "silent",
    plugins: [{ name: "stub-pdfjs", setup: (b) => b.onResolve({ filter: /^\.\/pdfjs$/ }, () => ({ path: stub })) }],
  });
  tl = await import(pathToFileURL(outfile).href + "?t=" + Date.now());
  pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
});

/** Same pipeline as extractTextLayout(), but with a Node-side pdf.js document. */
async function layoutOf(bytes) {
  const doc = await pdfjs.getDocument({
    data: new Uint8Array(bytes),
    isEvalSupported: false,
    useSystemFonts: false,
    standardFontDataUrl: path.join(root, "node_modules/pdfjs-dist/standard_fonts/"),
  }).promise;
  const out = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const viewport = page.getViewport({ scale: 1 });
    const content = await page.getTextContent();
    const items = [];
    for (const raw of content.items) {
      if (typeof raw.str !== "string" || !raw.str.trim()) continue;
      const box = tl.itemBox(raw, viewport);
      if (box) items.push(box);
    }
    out.push({ page: i - 1, width: viewport.width, height: viewport.height, rotated: page.rotate % 360 !== 0, items });
  }
  await doc.destroy();
  return out;
}

const inside = (rect, x, y) => x >= rect.x - 0.01 && x <= rect.x + rect.w + 0.01 && y >= rect.y - 0.01 && y <= rect.y + rect.h + 0.01;

async function fixture() {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const mono = await doc.embedFont(StandardFonts.Courier);

  // Page 1: plain Letter page.
  const p1 = doc.addPage([612, 792]);
  p1.drawText("SSN 123-45-6789", { x: 100, y: 500, size: 12, font });
  p1.drawText("Patient Jane Roe", { x: 100, y: 300, size: 12, font });

  // Page 2: cropped and rotated 90° — the case the old mapping got wrong.
  const p2 = doc.addPage([612, 792]);
  p2.setCropBox(10, 20, 390, 580); // → [10 20 400 600]
  p2.setRotation(degrees(90));
  p2.drawText("SSN 123-45-6789", { x: 100, y: 500, size: 12, font });

  // Page 3: one identifier written as two separate text runs on the same line (a font change
  // keeps pdf.js from merging them back into one item).
  const p3 = doc.addPage([612, 792]);
  p3.drawText("DOB 01/02/1980 SSN 123-45-", { x: 72, y: 700, size: 12, font });
  const w = font.widthOfTextAtSize("DOB 01/02/1980 SSN 123-45-", 12);
  p3.drawText("6789", { x: 72 + w, y: 700, size: 12, font: mono });

  return { bytes: await doc.save(), font };
}

test("itemBox: plain page — box sits on the baseline in top-left display space", async () => {
  const { bytes, font } = await fixture();
  const [page] = await layoutOf(bytes);
  const item = page.items.find((b) => b.str.startsWith("SSN"));
  assert.ok(item, "text item found");
  assert.equal(item.horizontal, true);
  assert.ok(Math.abs(item.x - 100) < 0.5, `x=${item.x}`);
  // baseline y=500 in PDF space → 292 from the top; the glyphs rise ~12pt above it.
  assert.ok(item.y < 292 - 8 && item.y > 292 - 14, `top=${item.y}`);
  assert.ok(item.y + item.h > 292 && item.y + item.h < 292 + 5, `bottom=${item.y + item.h}`);
  const expectedW = font.widthOfTextAtSize("SSN 123-45-6789", 12);
  assert.ok(Math.abs(item.w - expectedW) < 1, `w=${item.w} vs ${expectedW}`);
});

test("phiRegionsIn: SSN box covers only the number, not the label", async () => {
  const { bytes, font } = await fixture();
  const layout = await layoutOf(bytes);
  const ssn = tl.phiRegionsIn(layout).filter((r) => r.pageIndex === 0 && r.kind === "SSN");
  assert.equal(ssn.length, 1, JSON.stringify(tl.phiRegionsIn(layout)));
  const r = ssn[0].rect;
  const labelEnd = 100 + font.widthOfTextAtSize("SSN ", 12);
  const numberEnd = 100 + font.widthOfTextAtSize("SSN 123-45-6789", 12);
  // Character positions are interpolated, so allow a little slack either way.
  assert.ok(r.x > 100 + 4, `box starts at ${r.x}, should not cover the "SSN" label`);
  assert.ok(r.x < labelEnd + 3, `box starts at ${r.x}, after the number begins (${labelEnd})`);
  assert.ok(r.x + r.w >= numberEnd - 1, `box ends at ${r.x + r.w}, before the number ends (${numberEnd})`);
  assert.equal(ssn[0].whole, false);
});

test("itemBox + phiRegionsIn: cropped, rotated page boxes the text where it is displayed", async () => {
  const { bytes } = await fixture();
  const layout = await layoutOf(bytes);
  const page = layout[1];
  // CropBox 390×580 rotated 90° displays as 580 wide × 390 tall.
  assert.equal(Math.round(page.width), 580);
  assert.equal(Math.round(page.height), 390);
  const item = page.items.find((b) => b.str.startsWith("SSN"));
  assert.ok(item);
  assert.equal(item.horizontal, false, "text runs top-to-bottom on the rotated page");
  // pdf.js maps the baseline start (100,500) to (480,90) on this viewport; the box must include it,
  // and extend downwards along the text direction.
  assert.ok(inside(item, 479, 91), JSON.stringify(item));
  assert.ok(item.h > 60 && item.w < 20, `w=${item.w} h=${item.h}`);
  assert.ok(item.x >= 0 && item.x + item.w <= page.width && item.y >= 0 && item.y + item.h <= page.height);

  const regions = tl.phiRegionsIn(layout).filter((r) => r.pageIndex === 1);
  const ssn = regions.find((r) => r.kind === "SSN");
  assert.ok(ssn, JSON.stringify(regions));
  assert.equal(ssn.whole, true, "non-horizontal text is boxed whole (safe over-redaction)");
  assert.ok(inside(ssn.rect, item.x + item.w / 2, item.y + item.h / 2));
});

test("phiRegionsIn: an identifier split across text runs is still found", async () => {
  const { bytes } = await fixture();
  const layout = await layoutOf(bytes);
  assert.ok(layout[2].items.length >= 2, "fixture really has separate runs");
  const ssn = tl.phiRegionsIn(layout).filter((r) => r.pageIndex === 2 && r.kind === "SSN");
  assert.equal(ssn.length, 1);
  assert.equal(ssn[0].value.replace(/\D/g, ""), "123456789");
  const six = layout[2].items.find((b) => b.str === "6789");
  assert.ok(inside(ssn[0].rect, six.x + six.w - 0.5, six.y + six.h / 2), "box reaches into the second run");
});

test("stringRegionsIn: case-insensitive by default, exact when asked, no hits for blank query", async () => {
  const { bytes } = await fixture();
  const layout = await layoutOf(bytes);
  const loose = tl.stringRegionsIn(layout, "jane roe");
  assert.equal(loose.length, 1);
  assert.equal(loose[0].value, "Jane Roe");
  assert.equal(tl.stringRegionsIn(layout, "jane roe", true).length, 0);
  assert.equal(tl.stringRegionsIn(layout, "Jane Roe", true).length, 1);
  assert.equal(tl.stringRegionsIn(layout, "").length, 0);
  // Page 1 and page 2 both contain the SSN.
  assert.deepEqual(
    tl.stringRegionsIn(layout, "123-45-6789").map((r) => r.pageIndex),
    [0, 1, 2], // page 3 holds it split across two runs
  );
});

test("groupLines: joins touching runs without a space, separated runs with one", () => {
  const box = (str, x, y = 100, h = 10) => ({ str, x, y, w: str.length * 5, h, horizontal: true });
  const layout = [
    {
      page: 0,
      width: 600,
      height: 800,
      rotated: false,
      items: [box("6789", 135), box("123-45-", 100), box("Name:", 100, 200), box("Roe", 140, 201), { ...box("UP", 10, 10), horizontal: false }],
    },
  ];
  const lines = tl.groupLines(layout).map((l) => l.text);
  assert.deepEqual(lines, ["123-45-6789", "Name: Roe", "UP"]);
});
