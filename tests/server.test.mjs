// Server rules: size limit, idle deletion, versions, isolation, encryption at rest.
// Run with: node --test tests/server.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const MB = 1024 * 1024;
const root = path.resolve(import.meta.dirname, '..');

async function start(env) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rpdf-test-'));
  const port = 20000 + Math.floor(Math.random() * 20000);
  const proc = spawn('node', ['server/index.mjs'], { cwd: root, env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', DATA_DIR: dataDir, ...env } });
  await once(proc.stdout, 'data');
  const store = path.join(dataDir, 'redactpdf-temp-files');
  const files = () => fs.readdirSync(store, { recursive: true }).map(f => path.join(store, f)).filter(f => fs.statSync(f).isFile());
  return { base: `http://127.0.0.1:${port}`, port, proc, store, files };
}
const stop = async s => { if (s.proc.exitCode === null) { s.proc.kill('SIGTERM'); await once(s.proc, 'exit'); } };
const H = { 'x-redactpdf': '1' };
const pdf = (text = 'hello') => Buffer.from(`%PDF-1.7\n% ${text}\n%%EOF`);
const cookieOf = r => r.headers.get('set-cookie')?.split(';')[0];

async function upload(s, body, cookie, name = 'claim.pdf') {
  const r = await fetch(`${s.base}/api/documents`, { method: 'POST', body, headers: { ...H, 'x-file-name': encodeURIComponent(name), ...(cookie ? { cookie } : {}) } });
  return { status: r.status, cookie: cookieOf(r) ?? cookie, json: await r.json() };
}

/** Streams `size` bytes without holding them in memory. */
function streamUpload(s, size, { declare = true } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: s.port, path: '/api/documents', method: 'POST', headers: { ...H, 'x-file-name': 'big.pdf', ...(declare ? { 'content-length': size } : {}) } }, res => {
      let text = '';
      res.on('data', d => { text += d; });
      res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(text), cookie: res.headers['set-cookie']?.[0].split(';')[0] }));
    });
    let answered = false;
    req.on('response', () => { answered = true; });
    req.on('error', e => { if (!answered) reject(e); });
    const chunk = Buffer.alloc(MB, 0x20);
    let left = size;
    let first = true;
    const pump = () => {
      while (left > 0 && !answered) {
        const c = Buffer.from(chunk.subarray(0, Math.min(MB, left)));
        if (first) { c.write('%PDF-1.7\n'); first = false; }
        left -= c.length;
        if (!req.write(c)) { req.once('drain', pump); return; }
      }
      req.end();
    };
    pump();
  });
}

let s;
before(async () => { s = await start({}); });
after(() => stop(s));

test('accepts a file of exactly 500 MB and refuses one byte more', { timeout: 180_000 }, async () => {
  const ok = await streamUpload(s, 500 * MB);
  assert.equal(ok.status, 201);
  assert.equal(ok.json.versions[0].size, 500 * MB);
  const del = await fetch(`${s.base}/api/session`, { method: 'DELETE', headers: { ...H, cookie: ok.cookie } });
  assert.equal(del.status, 200);
  const declared = await streamUpload(s, 500 * MB + 1);
  assert.equal(declared.status, 413);
  const undeclared = await streamUpload(s, 500 * MB + 1, { declare: false });
  assert.equal(undeclared.status, 413);
  assert.deepEqual(s.files(), [], 'nothing left on disk');
});

test('refuses files that are not PDFs', async () => {
  const r = await upload(s, Buffer.from('<html>nope</html>'));
  assert.equal(r.status, 415);
  assert.deepEqual(s.files(), []);
});

test('keeps every version, and original and edited both download intact', async () => {
  const up = await upload(s, pdf('original'), undefined, 'Zoë claim.pdf');
  const { id } = up.json;
  const headers = { ...H, cookie: up.cookie };
  const r2 = await fetch(`${s.base}/api/documents/${id}/versions`, { method: 'POST', body: pdf('edited'), headers: { ...headers, 'x-action': 'Added%20marks', 'x-detail': '2%20text%20boxes' } });
  const doc = await r2.json();
  assert.deepEqual(doc.versions.map(v => [v.n, v.action, v.detail]), [[1, 'Uploaded', ''], [2, 'Added marks', '2 text boxes']]);
  const get = async n => { const r = await fetch(`${s.base}/api/documents/${id}/versions/${n}/file`, { headers }); return [Buffer.from(await r.arrayBuffer()).toString(), r.headers.get('content-disposition')]; };
  const [orig, cd] = await get(1);
  assert.match(orig, /original/);
  assert.match(cd, /filename\*=UTF-8''Zo%C3%AB%20claim\.pdf/);
  assert.match((await get(2))[0], /edited/);

  const r3 = await (await fetch(`${s.base}/api/documents/${id}/versions/1/restore`, { method: 'POST', headers })).json();
  assert.equal(r3.versions.at(-1).action, 'Restored version 1');
  await fetch(`${s.base}/api/documents/${id}/versions/1`, { method: 'DELETE', headers });
  assert.match((await get(3))[0], /original/, 'a restored copy survives deletion of its source');
  const cur = await fetch(`${s.base}/api/documents/${id}/versions/3`, { method: 'DELETE', headers });
  assert.equal(cur.status, 409, 'current version is protected');
  assert.equal(s.files().length, 2);
  await fetch(`${s.base}/api/documents/${id}`, { method: 'DELETE', headers });
  assert.deepEqual(s.files(), []);
});

test('files on disk are encrypted', async () => {
  const up = await upload(s, pdf('PATIENT-JANE-DOE'));
  const raw = fs.readFileSync(s.files()[0]);
  assert.ok(!raw.includes('PATIENT-JANE-DOE') && !raw.includes('%PDF'));
  await fetch(`${s.base}/api/session`, { method: 'DELETE', headers: { ...H, cookie: up.cookie } });
});

test("one visitor cannot see or open another visitor's file", async () => {
  const a = await upload(s, pdf('a'));
  const b = await upload(s, pdf('b'));
  const r = await fetch(`${s.base}/api/documents/${a.json.id}/versions/1/file`, { headers: { cookie: b.cookie } });
  assert.equal(r.status, 404);
  assert.equal((await fetch(`${s.base}/api/documents/${a.json.id}/versions/1/file`)).status, 404);
  const list = await (await fetch(`${s.base}/api/documents`, { headers: { cookie: b.cookie } })).json();
  assert.deepEqual(list.documents.map(d => d.id), [b.json.id]);
  const forged = await fetch(`${s.base}/api/session`, { method: 'DELETE', headers: { cookie: a.cookie } });
  assert.equal(forged.status, 403, 'requests without the app header are blocked');
});

test('does not serve files outside dist', async () => {
  for (const p of ['/../package.json', '/%2e%2e/package.json', '/..%2fserver%2findex.mjs']) {
    const status = await new Promise(res => http.get({ host: '127.0.0.1', port: s.port, path: p }, r => { r.resume(); res(r.statusCode); }));
    assert.equal(status, 404, p);
  }
});

test('deletes after inactivity; activity extends the time; listing does not', { timeout: 30_000 }, async () => {
  const q = await start({ IDLE_MINUTES: String(3 / 60) }); // 3 seconds
  try {
    const kept = await upload(q, pdf('kept'));
    const idle = await upload(q, pdf('idle'), kept.cookie);
    const headers = { ...H, cookie: kept.cookie };
    const list = async () => (await (await fetch(`${q.base}/api/documents`, { headers })).json()).documents.map(d => d.id);
    for (let i = 0; i < 5; i++) {
      await new Promise(r => setTimeout(r, 1000));
      await fetch(`${q.base}/api/documents/${kept.json.id}/touch`, { method: 'POST', headers });
      await list();
    }
    assert.deepEqual(await list(), [kept.json.id], 'idle file is gone even though the list was polled');
    assert.equal(q.files().length, 1);
    await new Promise(r => setTimeout(r, 4000));
    assert.deepEqual(await list(), []);
    assert.deepEqual(q.files(), []);
    assert.equal((await fetch(`${q.base}/api/documents/${idle.json.id}/versions/1/file`, { headers })).status, 404);
  } finally { await stop(q); }
});

test('stopping the server removes temporary files', async () => {
  const q = await start({});
  await upload(q, pdf());
  assert.equal(q.files().length, 1);
  await stop(q);
  assert.equal(fs.existsSync(q.store), false);
});
