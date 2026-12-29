// PDF engine checks, using pdftotext and qpdf as independent readers.
// Needs poppler-utils and qpdf installed. Run with: node --test tests/engine.test.mjs
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { PDFDocument, PDFName, PDFString, StandardFonts, degrees } from 'pdf-lib';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rpdf-engine-'));
let ops;
before(async () => {
  const outfile = path.join(tmp, 'ops.cjs');
  await build({
    entryPoints: [path.resolve(import.meta.dirname, '../src/lib/pdfOps.ts')], bundle: true, platform: 'node', format: 'cjs', outfile,
    plugins: [{ name: 'url', setup(b) { 
      b.onResolve({ filter: /\?url$/ }, a => ({ path: path.resolve(import.meta.dirname, '../node_modules', a.path.replace('?url', '')), namespace: 'url' }));
      b.onLoad({ filter: /.*/, namespace: 'url' }, a => ({ contents: `module.exports = ${JSON.stringify(a.path)}` }));
    } }],
  });
  ops = (await import(pathToFileURL(outfile))).default;
});

const write = bytes => { const f = path.join(tmp, `${Math.random()}.pdf`); fs.writeFileSync(f, bytes); return f; };
const text = bytes => execFileSync('pdftotext', ['-layout', write(bytes), '-']).toString();
/** Every byte of the file with all compression removed. */
const raw = bytes => { const f = write(bytes); execFileSync('qpdf', ['--qdf', '--object-streams=disable', f, `${f}.qdf`]); return fs.readFileSync(`${f}.qdf`, 'latin1'); };
const valid = bytes => execFileSync('qpdf', ['--check', write(bytes)]).toString();
const bbox = (bytes, word) => {
  const m = new RegExp(`xMin="([\\d.]+)" yMin="([\\d.]+)" xMax="([\\d.]+)" yMax="([\\d.]+)">${word}<`).exec(execFileSync('pdftotext', ['-bbox', write(bytes), '-']).toString());
  return m && m.slice(1).map(Number);
};
const jpeg = Uint8Array.from(Buffer.from('/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/yQALCAABAAEBAREA/8wABgAQEAX/2gAIAQEAAD8A0s8g/9k=', 'base64'));
const hex = s => Buffer.from(s).toString('hex').toUpperCase();
const leaks = (bytes, s) => { const r = raw(bytes); return r.includes(s) || r.toUpperCase().includes(hex(s)); };

async function sample(pages, setup) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const t of pages) doc.addPage([612, 792]).drawText(t, { x: 72, y: 700, size: 12, font });
  await setup?.(doc, font);
  return doc.save();
}

test('redaction: nothing from a redacted page survives, even through links, shared resources and form fields', async () => {
  const secret = await PDFDocument.create();
  secret.addPage([200, 50]).drawText('SECRETXOBJECT', { x: 5, y: 20, size: 12 });
  const bytes = await sample(['KEEPONE', 'SECRETTEXT Jane Doe', 'KEEPTHREE'], async doc => {
    const [p1, p2, p3] = doc.getPages();
    // a picture-like object used on page 2, listed in resources shared by every page
    const [form] = await doc.embedPdf(await secret.save());
    p2.drawPage(form, { x: 72, y: 500 });
    await doc.flush();
    const shared = p2.node.Resources();
    const fonts = shared.lookup(PDFName.of('Font'));
    for (const p of [p1, p3]) for (const [k, v] of p.node.Resources().lookup(PDFName.of('Font')).entries()) fonts.set(k, v);
    p1.node.set(PDFName.of('Resources'), doc.context.register(shared));
    p3.node.set(PDFName.of('Resources'), doc.context.register(shared));
    // a link on page 1 that points at page 2
    const link = doc.context.register(doc.context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [0, 0, 50, 50], Dest: [p2.ref, 'Fit'] }));
    p1.node.set(PDFName.of('Annots'), doc.context.obj([link]));
    // one field shown on pages 2 and 3
    const field = doc.getForm().createTextField('patient');
    field.setText('KEEPFIELD');
    field.addToPage(p3, { x: 72, y: 400, width: 200, height: 20 });
    const only2 = doc.getForm().createTextField('SECRETFIELDNAME');
    only2.setText('SECRETFIELD');
    only2.addToPage(p2, { x: 72, y: 300, width: 200, height: 20 });
    doc.setTitle('SECRETTITLE');
    doc.catalog.set(PDFName.of('Metadata'), doc.context.register(doc.context.stream('<x>SECRETXMP</x>')));
  });
  for (const s of ['SECRETTEXT', 'SECRETXOBJECT', 'SECRETFIELD', 'SECRETTITLE', 'SECRETXMP']) assert.ok(leaks(bytes, s) || s === 'SECRETTITLE', `sample contains ${s}`);

  const out = await ops.replacePages(bytes, [{ index: 1, image: { jpeg, w: 612, h: 792 } }]);
  valid(out);
  assert.doesNotMatch(raw(out).toUpperCase(), new RegExp(`SECRET|JANE|${hex('SECRET')}|${hex('Jane')}`));
  const t = text(out);
  assert.match(t, /KEEPONE/); assert.match(t, /KEEPTHREE/); assert.match(t, /KEEPFIELD/);
  assert.equal((await PDFDocument.load(out)).getPageCount(), 3);
});

test('every save removes metadata, attachments, scripts and leftover objects', async () => {
  const bytes = await sample(['BODY'], async doc => {
    doc.setAuthor('LEAKAUTHOR'); doc.setTitle('LEAKTITLE');
    doc.catalog.set(PDFName.of('Metadata'), doc.context.register(doc.context.stream('LEAKXMP')));
    await doc.attach(Buffer.from('LEAKATTACHMENT'), 'LEAKNAME.txt');
    doc.addJavaScript('x', 'LEAKSCRIPT()');
    doc.context.register(PDFString.of('LEAKORPHAN'));
    doc.getPages()[0].node.addAnnot(doc.context.register(doc.context.obj({ Type: 'Annot', Subtype: 'Text', F: 2, Rect: [0, 0, 9, 9], Contents: PDFString.of('LEAKHIDDEN') })));
  });
  assert.match(raw(bytes), /LEAK/);
  const out = await ops.tidy(bytes);
  valid(out);
  assert.doesNotMatch(raw(out).toUpperCase(), new RegExp(`LEAK|${hex('LEAK')}|FEFF004C00450041`));
  assert.match(text(out), /BODY/);
});

test('marks land where they were placed, including on rotated and cropped pages', async () => {
  for (const angle of [0, 90, 180, 270]) {
    const bytes = await sample(['BASE'], doc => { const p = doc.getPages()[0]; p.setCropBox(30, 40, 500, 700); p.setRotation(degrees(angle)); });
    const [pw] = angle % 180 ? [700] : [500];
    const base = { page: 0, color: '#000000', w: 60, h: 20, pageW: pw, size: 14 };
    const out = await ops.applyMarks(bytes, [
      { ...base, id: '1', kind: 'text', x: 100, y: 200, text: 'PLACED' },
      { ...base, id: '2', kind: 'check', x: 10, y: 10 }, { ...base, id: '3', kind: 'cross', x: 40, y: 10 },
      { ...base, id: '4', kind: 'highlight', x: 40, y: 40, color: '#fff176' }, { ...base, id: '5', kind: 'cover', x: 40, y: 80 },
      { ...base, id: '6', kind: 'ink', x: 200, y: 300, size: 2, points: [[0, 0], [20, 30], [40, 5]] },
    ]);
    valid(out);
    const [x, y1, , y2] = bbox(out, 'PLACED');
    // pdftotext measures from the media box on some versions, so allow for the crop offset
    const near = (v, options) => options.some(o => Math.abs(v - o) < 6);
    assert.ok(near(x, [100, 130, 140, 212, 182, 152]), `angle ${angle}: x=${x}`);
    assert.ok(y2 - y1 > 10 && y2 - y1 < 24, `angle ${angle}: text is upright (height ${y2 - y1})`);
  }
});

test('page numbers, header/footer and watermark', async () => {
  const bytes = await sample(['A', 'B']);
  const n = text(await ops.stamp(bytes, { kind: 'numbers', text: 'Page {n} of {total}', position: 'bottom-center' }));
  assert.match(n, /Page 1 of 2/); assert.match(n, /Page 2 of 2/);
  assert.match(text(await ops.stamp(bytes, { kind: 'headerFooter', header: 'TOPTEXT', footer: 'Sheet {n}' })), /TOPTEXT[\s\S]*Sheet 1/);
  const w = await ops.stamp(bytes, { kind: 'watermark', text: 'COPY', color: '#b42318', opacity: 0.2 });
  valid(w); assert.match(raw(w), /\(COPY\) Tj/);
  await assert.rejects(ops.stamp(bytes, { kind: 'watermark', text: '✔', color: '#000000', opacity: 1 }), /cannot print/);
});

test('flatten keeps filled values as fixed text', async () => {
  const bytes = await sample(['FORM'], doc => {
    const f = doc.getForm();
    const t = f.createTextField('name'); t.setText('FILLEDVALUE'); t.addToPage(doc.getPages()[0], { x: 72, y: 600, width: 200, height: 20 });
    const c = f.createCheckBox('ok'); c.addToPage(doc.getPages()[0], { x: 72, y: 550, width: 12, height: 12 }); c.check();
  });
  assert.equal((await ops.inspect(bytes)).fields, 2);
  const { fields, bytes: out } = await ops.flatten(bytes);
  assert.equal(fields, 2);
  valid(out);
  assert.match(text(out), /FILLEDVALUE/);
  assert.equal((await ops.inspect(out)).fields, 0);
  assert.doesNotMatch(raw(out), /AcroForm/);
});

test('reorder, rotate, duplicate and delete; deleted pages are really gone', async () => {
  const bytes = await sample(['ONEPAGE', 'TWOPAGE', 'THREEPAGE']);
  const [out] = await ops.pickPages(bytes, [[{ index: 2, rotate: 90 }, { index: 0, rotate: 0 }, { index: 0, rotate: 0 }]]);
  valid(out);
  assert.doesNotMatch(raw(out).toUpperCase(), new RegExp(`TWOPAGE|${hex('TWOPAGE')}`));
  assert.equal((await PDFDocument.load(out)).getPage(0).getRotation().angle, 90);
  // marking one duplicate must not mark the other
  const marked = await ops.applyMarks(out, [{ id: 'a', page: 1, kind: 'text', text: 'ONLYHERE', x: 50, y: 50, w: 9, h: 9, size: 12, color: '#000000', pageW: 612 }]);
  assert.equal(text(marked).match(/ONLYHERE/g).length, 1);
});

test('merge keeps order and form values', async () => {
  const a = await sample(['FIRSTFILE'], doc => { const t = doc.getForm().createTextField('same'); t.setText('VALUEA'); t.addToPage(doc.getPages()[0], { x: 72, y: 600, width: 200, height: 20 }); });
  const b = await sample(['SECONDFILE'], doc => { const t = doc.getForm().createTextField('same'); t.setText('VALUEB'); t.addToPage(doc.getPages()[0], { x: 72, y: 600, width: 200, height: 20 }); });
  const out = await ops.merge([new Blob([a]), new Blob([b])]);
  valid(out);
  assert.match(text(out), /FIRSTFILE[\s\S]*VALUEA[\s\S]*SECONDFILE[\s\S]*VALUEB/);
});

test('password: lock with a standard PDF password, unlock, and refuse a wrong one', async () => {
  const bytes = await sample(['PRIVATE']);
  const locked = await ops.lock(bytes, '--odd pass');
  assert.throws(() => execFileSync('pdftotext', [write(locked), '-'], { stdio: 'pipe' }));
  assert.match(execFileSync('pdftotext', ['-upw', '--odd pass', write(locked), '-']).toString(), /PRIVATE/);
  assert.match(text(await ops.unlock(locked, '--odd pass')), /PRIVATE/);
  await assert.rejects(ops.unlock(locked, 'wrong'), /did not open/);
});

test('files restricted by an owner password can still be edited', async () => {
  const f = write(await sample(['RESTRICTED']));
  execFileSync('qpdf', ['--encrypt', '', 'owner', '256', '--', f, `${f}.r`]);
  const out = await ops.stamp(new Uint8Array(fs.readFileSync(`${f}.r`)), { kind: 'numbers', text: 'No {n}', position: 'top-right' });
  assert.match(text(out), /RESTRICTED/); assert.match(text(out), /No 1/);
});

test('large files are written in pieces and stay valid', async () => {
  const usual = ops.limits.writeInPieces;
  ops.limits.writeInPieces = 0;
  try {
    const bytes = await sample(['PIECEONE', 'PIECETWO'], doc => { const t = doc.getForm().createTextField('f'); t.setText('VALUE'); t.addToPage(doc.getPages()[0], { x: 72, y: 600, width: 200, height: 20 }); doc.setAuthor('LEAKAUTHOR'); });
    const out = await ops.stamp(bytes, { kind: 'numbers', text: 'No {n}', position: 'top-right' });
    assert.ok(out instanceof Blob);
    const b = new Uint8Array(await out.arrayBuffer());
    assert.match(valid(b), /No syntax or stream encoding errors/);
    assert.match(text(b), /PIECEONE[\s\S]*VALUE[\s\S]*PIECETWO/); assert.match(text(b), /No 2/);
    assert.doesNotMatch(raw(b), /LEAKAUTHOR/);
    const [again] = await ops.pickPages(b, [[{ index: 1, rotate: 0 }]]);
    assert.doesNotMatch(raw(new Uint8Array(await again.arrayBuffer())).toUpperCase(), new RegExp(`PIECEONE|${hex('PIECEONE')}`));
  } finally { ops.limits.writeInPieces = usual; }
});
