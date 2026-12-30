// Small pure helpers: PHI patterns, page-range parsing, DOCX/CSV conversion, page labels.
// Run: npm test
import test, { before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import JSZip from "jszip";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outDir = path.join(root, "node_modules/.cache/clearpacket-tests");
let lib;

before(async () => {
  fs.mkdirSync(outDir, { recursive: true });
  const entry = path.join(outDir, "lib-entry.ts");
  fs.writeFileSync(
    entry,
    [
      `export * from ${JSON.stringify(path.join(root, "src/lib/phiScan.ts"))};`,
      `export * from ${JSON.stringify(path.join(root, "src/lib/format.ts"))};`,
      `export * from ${JSON.stringify(path.join(root, "src/lib/office.ts"))};`,
    ].join("\n"),
  );
  const outfile = path.join(outDir, "lib.mjs");
  await build({
    entryPoints: [entry],
    outfile,
    bundle: true,
    format: "esm",
    platform: "node",
    packages: "external",
    logLevel: "silent",
  });
  lib = await import(pathToFileURL(outfile).href + "?t=" + Date.now());
});

const phones = (text) => lib.scanForPhi([text]).filter((h) => h.kind === "Phone").map((h) => h.value);

test("Phone pattern keeps the bracket and country code, ignores digits inside IDs", () => {
  assert.deepEqual(phones("Call (555) 123-4567 today"), ["(555) 123-4567"]);
  assert.deepEqual(phones("tel +1 555.123.4567"), ["+1 555.123.4567"]);
  assert.deepEqual(phones("fax 555-123-4567"), ["555-123-4567"]);
  assert.deepEqual(phones("Ref X12555-123-4567"), []);
});

test("parseRanges: clamps, keeps order and drops ranges outside the document", () => {
  assert.deepEqual(lib.parseRanges("1-3, 5", 10), [[0, 1, 2], [4]]);
  assert.deepEqual(lib.parseRanges("3-1", 10), [[0, 1, 2]]);
  assert.deepEqual(lib.parseRanges("8-20", 10), [[7, 8, 9]]);
  // Previously "15-20" on a 10-page file silently became page 10.
  assert.deepEqual(lib.parseRanges("15-20, 11", 10), []);
  assert.deepEqual(lib.parseRanges("", 10), []);
});

test("csvToBlocks: column widths follow the capped cell text", () => {
  const long = "x".repeat(200);
  const blocks = lib.csvToBlocks(`Code,Description,Amount\n99213,${long},120.00\n`);
  const row = blocks.find((b) => b.text.startsWith("99213"));
  assert.ok(row.text.includes("…"), "long cell is truncated");
  // 5 + 2 + 38 + 2 + 6 = 53 — not 200+ characters wide.
  assert.ok(row.text.trimEnd().length <= 60, `row is ${row.text.length} characters wide`);
  assert.equal(blocks[0].heading, true);
});

async function docx(bodyXml) {
  const zip = new JSZip();
  zip.file(
    "word/document.xml",
    `<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${bodyXml}</w:body></w:document>`,
  );
  return new Uint8Array(await zip.generateAsync({ type: "uint8array" }));
}

test("docxToBlocks: tabs, line breaks, entities, empty paragraphs and headings", async () => {
  const bytes = await docx(
    [
      `<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Claim summary</w:t></w:r></w:p>`,
      `<w:p/>`,
      `<w:p w:rsidR="00A1"><w:r><w:t>Code</w:t><w:tab /><w:t>99213</w:t><w:br/><w:t xml:space="preserve">Paid &#x2713; &#128512; &amp; done</w:t></w:r></w:p>`,
      `<w:p><w:pPr><w:pStyle w:val="Título1"/></w:pPr><w:r><w:t>Resumen</w:t></w:r></w:p>`,
    ].join(""),
  );
  const blocks = await lib.docxToBlocks(bytes);
  assert.deepEqual(blocks, [
    { text: "Claim summary", heading: true },
    { text: "Code\t99213\nPaid ✓ 😀 & done", heading: false },
    { text: "Resumen", heading: true },
  ]);
});
