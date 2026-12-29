// The whole app in Chromium against the real server. Build first.
// Needs poppler-utils. Run with: node --test tests/app.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import { PDFDocument, StandardFonts, degrees } from 'pdf-lib';

const root = path.resolve(import.meta.dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rpdf-app-'));
const shots = process.env.SHOTS;
let server, base, browser;

async function serve(env = {}) {
  const port = 20000 + Math.floor(Math.random() * 20000);
  const proc = spawn('node', ['server/index.mjs'], { cwd: root, env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', DATA_DIR: fs.mkdtempSync(path.join(tmp, 'data-')), ...env } });
  await once(proc.stdout, 'data');
  return { proc, base: `http://127.0.0.1:${port}` };
}

async function fixture(name, { password } = {}) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  ['PATIENT JANE DOE', 'SECONDPAGE', 'THIRDPAGE'].forEach((t, i) => {
    const p = doc.addPage([612, 792]);
    p.drawText(t, { x: 72, y: 700, size: 18, font });      // near the top
    p.drawText('BOTTOMLINE', { x: 72, y: 90, size: 18, font }); // near the bottom
    if (i === 2) p.setRotation(degrees(90));
  });
  const f = doc.getForm().createTextField('payer');
  f.setText('ACMEPAYER');
  f.addToPage(doc.getPage(1), { x: 72, y: 500, width: 200, height: 24 });
  const file = path.join(tmp, name);
  fs.writeFileSync(file, await doc.save());
  if (password) { execFileSync('qpdf', ['--encrypt', password, password, '256', '--', file, `${file}.e`]); fs.renameSync(`${file}.e`, file); }
  return file;
}
const text = (file, ...args) => execFileSync('pdftotext', [...args, file, '-']).toString();

async function open(url = base, options = {}) {
  const context = await browser.newContext({ acceptDownloads: true, viewport: { width: 1280, height: 1500 }, ...options });
  const page = await context.newPage();
  page.problems = [];
  page.outside = [];
  page.on('pageerror', e => page.problems.push(String(e)));
  page.on('console', m => { if (m.type() === 'error') page.problems.push(m.text()); });
  page.on('request', r => { if (!r.url().startsWith(url) && !/^(blob|data):/.test(r.url())) page.outside.push(r.url()); });
  await page.goto(url);
  return page;
}
const upload = async (page, ...files) => { await page.locator('input[type=file]').first().setInputFiles(files); };
const save = async (page, button) => { const [d] = await Promise.all([page.waitForEvent('download'), button.click()]); const f = path.join(tmp, `${Math.random()}-${d.suggestedFilename()}`); await d.saveAs(f); return { file: f, name: d.suggestedFilename() }; };
const shot = (page, name) => shots && page.screenshot({ path: path.join(shots, `${name}.png`) });
const stageReady = page => page.getByRole('img', { name: /^Page \d/ }).waitFor().then(() => page.waitForTimeout(500));
/** Page point (from the top-left, in PDF units) to screen position. */
async function spot(page, x, y, pageWidth = 612) { const b = await page.getByRole('img', { name: /^Page \d/ }).boundingBox(); const k = b.width / pageWidth; return [b.x + x * k, b.y + y * k]; }
async function dragOver(page, x1, y1, x2, y2) { const a = await spot(page, x1, y1); const b = await spot(page, x2, y2); await page.mouse.move(...a); await page.mouse.down(); await page.mouse.move((a[0] + b[0]) / 2, (a[1] + b[1]) / 2); await page.mouse.move(...b); await page.mouse.up(); }

before(async () => { ({ proc: server, base } = await serve()); browser = await chromium.launch(); });
after(async () => { await browser?.close(); server?.kill(); });

test('upload, edit, save, then download the original and the edited PDF', { timeout: 90_000 }, async () => {
  const page = await open();
  await shot(page, 'home-empty');
  const file = await fixture('claim.pdf');
  await upload(page, file);
  await stageReady(page);
  await page.mouse.click(...await spot(page, 200, 300));
  await page.keyboard.type('TYPEDTEXT');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Check', exact: true }).click();
  await page.mouse.click(...await spot(page, 300, 400));
  await page.getByRole('button', { name: 'X mark' }).click();
  await page.mouse.click(...await spot(page, 330, 400));
  await page.getByRole('button', { name: 'Highlight' }).click();
  await dragOver(page, 70, 72, 260, 98);
  await page.getByRole('button', { name: 'Draw' }).click();
  await dragOver(page, 400, 500, 480, 540);
  await page.getByRole('button', { name: 'Signature' }).click();
  const pad = await page.getByLabel('Signature area').boundingBox();
  await page.mouse.move(pad.x + 40, pad.y + 60); await page.mouse.down(); await page.mouse.move(pad.x + 200, pad.y + 20, { steps: 6 }); await page.mouse.move(pad.x + 300, pad.y + 90, { steps: 6 }); await page.mouse.up();
  await page.getByRole('button', { name: 'Use signature' }).click();
  await page.mouse.click(...await spot(page, 300, 620));
  await shot(page, 'edit');
  await page.getByRole('button', { name: 'Save as new version' }).click();
  await page.getByText('Saved as version 2.').waitFor();
  await stageReady(page);
  await shot(page, 'edit-saved');

  const edited = await save(page, page.getByRole('button', { name: 'Download edited' }));
  const original = await save(page, page.getByRole('button', { name: 'Download original' }));
  assert.equal(edited.name, 'claim (version 2).pdf');
  assert.equal(original.name, 'claim.pdf');
  assert.deepEqual(fs.readFileSync(original.file), fs.readFileSync(file), 'the original is byte for byte what was uploaded');
  const [, x, y] = /xMin="([\d.]+)" yMin="([\d.]+)"[^>]*>TYPEDTEXT/.exec(text(edited.file, '-bbox')).map(Number);
  assert.ok(Math.abs(x - 200) < 3 && Math.abs(y - 293) < 6, `text landed at ${x}, ${y}`);

  await page.getByRole('button', { name: 'History' }).click();
  await page.getByText(/1 text box, 1 check mark, 1 X mark, 1 highlight, 1 drawing, 1 signature on page 1/).waitFor();
  await shot(page, 'history');
  await page.getByRole('button', { name: 'Restore' }).click();
  await page.getByText(/^Restored version 1/).waitFor();
  await page.getByRole('tab', { name: 'App updates' }).click();
  await shot(page, 'updates');

  await page.reload();
  await page.getByText('claim.pdf').first().waitFor();
  assert.deepEqual(page.problems, []);
  assert.deepEqual(page.outside, [], 'no requests to other sites');
  const kept = await page.evaluate(async () => [localStorage.length, sessionStorage.length, (await indexedDB.databases()).length, (await caches.keys()).length, document.cookie]);
  assert.deepEqual(kept, [0, 0, 0, 0, '']);
  await page.context().close();
});

test('redaction removes the marked text and only from the marked place', { timeout: 90_000 }, async () => {
  const page = await open(`${base}/#/redact`);
  await upload(page, await fixture('redact.pdf'));
  await stageReady(page);
  await dragOver(page, 60, 65, 330, 105); // the name near the top of page 1
  await shot(page, 'redact');
  await page.getByText('Delete earlier versions afterwards').click();
  await page.getByRole('button', { name: 'Redact 1 area' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Redact' }).click();
  await page.getByText('Earlier versions deleted.').waitFor();
  await stageReady(page);
  await shot(page, 'redact-saved');
  const { file } = await save(page, page.getByRole('button', { name: 'Download edited' }));
  assert.equal(await page.getByRole('button', { name: 'Download original' }).count(), 0);
  const t = text(file);
  assert.doesNotMatch(t, /JANE|DOE|PATIENT/);
  assert.match(t, /SECONDPAGE/); assert.match(t, /ACMEPAYER/); assert.match(t, /THIRDPAGE/);
  assert.match(execFileSync('pdfinfo', [file]).toString(), /612 x 792/);
  // the picture: black where the box was drawn, and the bottom line still readable
  execFileSync('pdftoppm', ['-r', '72', '-f', '1', '-l', '1', '-gray', file, path.join(tmp, 'r')]);
  const ppm = fs.readFileSync(fs.readdirSync(tmp).filter(f => f.startsWith('r-') && f.endsWith('.pgm')).map(f => path.join(tmp, f))[0]);
  const px = (x, y) => ppm[ppm.length - 612 * 792 + y * 612 + x];
  assert.ok(px(100, 85) < 30 && px(300, 85) < 30, 'black over the name');
  assert.ok(px(100, 792 - 85) > 0 && px(400, 700) > 240 && px(400, 200) > 240, 'nothing blacked out elsewhere');
  assert.deepEqual(page.problems, []);
  await page.context().close();
});

test('every other tool saves or downloads a correct file', { timeout: 180_000 }, async () => {
  const page = await open();
  await upload(page, await fixture('tools.pdf'));
  await stageReady(page);
  const go = async id => { await page.goto(`${base}/#/${id}`); };
  const saved = async n => { await page.getByText(`Saved as version ${n}.`).waitFor({ timeout: 60_000 }); };
  const latest = () => save(page, page.getByRole('button', { name: 'Download edited' }));

  await go('organize');
  await page.getByRole('button', { name: 'Delete page 2' }).click();
  for (let i = 0; i < 3; i++) await page.getByRole('button', { name: 'Rotate page 2' }).click(); // stands the sideways page upright
  await page.getByRole('button', { name: 'Move page 1 later' }).click();
  await page.waitForTimeout(600);
  await shot(page, 'organize');
  await page.getByRole('button', { name: 'Save as new version' }).click();
  await saved(2);
  assert.match(text((await latest()).file), /THIRDPAGE[\s\S]*PATIENT JANE/);

  await go('stamp');
  await page.getByRole('button', { name: 'Save as new version' }).click();
  await saved(3);
  assert.match(text((await latest()).file), /Page 1 of 2[\s\S]*Page 2 of 2/);

  await go('flatten');
  await page.getByRole('button', { name: /Remove hidden details|Flatten form/ }).click();
  await saved(4);

  await go('compress');
  await page.getByRole('button', { name: /^Compress/ }).click();
  await page.evaluate(() => { location.hash = '#/split'; });
  await page.getByText('Leave while this is still running?').waitFor();
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
  await page.getByText(/already smaller|150 DPI: /).last().waitFor({ timeout: 60_000 });

  await go('split');
  await page.getByText('Page 2', { exact: true }).waitFor();
  const part = await save(page, page.getByRole('button', { name: 'Extract pages' }));
  assert.match(text(part.file), /THIRDPAGE/); assert.doesNotMatch(text(part.file), /PATIENT/);

  await go('merge');
  await page.getByRole('button', { name: /^Add tools/ }).first().click();
  await page.getByRole('button', { name: /^Add tools/ }).first().click();
  await shot(page, 'merge');
  await page.getByRole('button', { name: 'Merge 2 files' }).click();
  await page.getByText('Merged.pdf').waitFor();
  await shot(page, 'home-files');

  await go('lock');
  await page.getByLabel('Password', { exact: true }).fill('longpassword');
  await page.getByLabel('Password again').fill('longpassword');
  const locked = await save(page, page.getByRole('button', { name: 'Download locked copy' }));
  assert.match(text(locked.file, '-upw', 'longpassword'), /PATIENT/);

  await go('to-images');
  const zip = await save(page, page.getByRole('button', { name: /Download 3 pictures/ }));
  assert.equal(fs.readFileSync(zip.file).subarray(0, 2).toString(), 'PK');

  await go('text');
  await page.getByRole('button', { name: 'Copy out the text' }).click();
  await page.waitForFunction(() => document.querySelector('textarea').value.includes('PATIENT JANE DOE'));
  await page.getByLabel('Pages').fill('2');
  await page.getByRole('button', { name: /OCR/ }).click();
  await page.waitForFunction(() => /BOTTOMLINE/.test(document.querySelector('textarea').value) && !/Page 1/.test(document.querySelector('textarea').value), null, { timeout: 90_000 });
  await shot(page, 'text');

  await go('from-images');
  const png = path.join(tmp, 'scan.png');
  await page.screenshot({ path: png });
  await page.locator('input[type=file]').setInputFiles([png]);
  await page.getByText('1. scan.png').waitFor();
  await page.getByRole('button', { name: 'Make PDF' }).click();
  await page.getByText('Scans.pdf').waitFor();

  await page.getByRole('button', { name: 'Delete all files' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Delete all files' }).click();
  await page.getByText('All files and versions deleted.').waitFor();
  assert.equal((await page.evaluate(() => fetch('/api/documents').then(r => r.json()))).documents.length, 0);
  assert.deepEqual(page.problems, []);
  assert.deepEqual(page.outside, []);
  await page.context().close();
});

test('unsaved marks: leaving asks first; undo works; wrong files are refused with a reason', { timeout: 60_000 }, async () => {
  const page = await open();
  fs.writeFileSync(path.join(tmp, 'fake.pdf'), 'not a pdf at all');
  await upload(page, path.join(tmp, 'fake.pdf'));
  await page.getByText('"fake.pdf" is not a PDF.').waitFor();
  await upload(page, await fixture('dirty.pdf'));
  await stageReady(page);
  await page.getByRole('button', { name: 'Check', exact: true }).click();
  await page.mouse.click(...await spot(page, 300, 400));
  await page.mouse.click(...await spot(page, 340, 400));
  assert.equal(await page.locator('[data-mark]').count(), 2);
  await page.getByRole('button', { name: 'Undo' }).click();
  assert.equal(await page.locator('[data-mark]').count(), 1);
  await page.getByRole('link', { name: 'Version history' }).click();
  await page.getByText('Leave without saving?').waitFor();
  await page.getByRole('button', { name: 'Cancel' }).click();
  assert.equal(await page.locator('[data-mark]').count(), 1, 'work is still there');
  await page.context().close();
});

test('password-protected upload can be unlocked and edited', { timeout: 60_000 }, async () => {
  const page = await open();
  await upload(page, await fixture('locked.pdf', { password: 'sesame123' }));
  await page.getByText('This PDF needs its password').waitFor();
  await page.getByLabel('Password').fill('wrong');
  await page.getByRole('button', { name: 'Unlock PDF' }).click();
  await page.getByText(/did not open the file/).waitFor();
  await page.getByLabel('Password').fill('sesame123');
  await page.getByRole('button', { name: 'Unlock PDF' }).click();
  await stageReady(page);
  await page.context().close();
});

test('an idle file disappears and the page says so; using the page keeps it', { timeout: 60_000 }, async () => {
  const s = await serve({ IDLE_MINUTES: String(8 / 60) });
  try {
    const page = await open(s.base);
    await upload(page, await fixture('idle.pdf'));
    await stageReady(page);
    for (let i = 0; i < 6; i++) { await page.waitForTimeout(2000); await page.keyboard.press('Shift'); }
    assert.equal(await page.getByRole('button', { name: 'Download', exact: true }).count(), 1, 'still there after 12 s of use');
    await page.getByText(/"idle.pdf" and its versions were deleted/).waitFor({ timeout: 20_000 });
    await page.context().close();
  } finally { s.proc.kill(); }
});

test('without the server the app still works, in the browser only', { timeout: 60_000 }, async () => {
  const html = fs.readFileSync(path.join(root, 'dist/index.html'));
  const plain = http.createServer((_q, r) => { r.setHeader('Content-Type', 'text/html'); r.end(html); }).listen(0);
  await once(plain, 'listening');
  try {
    const page = await open(`http://127.0.0.1:${plain.address().port}`);
    await page.getByText('Server storage is not connected here.').waitFor();
    await upload(page, await fixture('offline.pdf'));
    await stageReady(page);
    await page.context().setOffline(true);
    await page.mouse.click(...await spot(page, 200, 300));
    await page.keyboard.type('NOSERVER');
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Save as new version' }).click();
    await page.getByText('Saved as version 2.').waitFor();
    assert.match(text((await save(page, page.getByRole('button', { name: 'Download edited' }))).file), /NOSERVER/);
    await page.context().close();
  } finally { plain.close(); }
});

test('phone: no sideways scrolling, and text can be placed by touch', { timeout: 60_000 }, async () => {
  const page = await open(base, { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
  const fits = async () => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${page.url()} fits the screen`);
  await fits(); await shot(page, 'phone-home');
  await upload(page, await fixture('a very long file name for a claim packet from the clearinghouse 2026.pdf'));
  await stageReady(page);
  await fits(); await shot(page, 'phone-edit');
  await page.touchscreen.tap(...await spot(page, 200, 200));
  await page.keyboard.type('TOUCHED');
  await page.keyboard.press('Escape');
  await page.getByText('TOUCHED').waitFor();
  await shot(page, 'phone-typed');
  await page.getByRole('button', { name: 'Save as new version' }).click();
  await page.getByText('Saved as version 2.').waitFor();
  for (const id of ['', 'history', 'privacy', 'redact', 'organize', 'split', 'stamp', 'compress']) { await page.goto(`${base}/#/${id}`); await page.waitForTimeout(500); await fits(); if (id === '' || id === 'history') await shot(page, `phone-${id || 'files'}`); }
  await page.context().close();
});
