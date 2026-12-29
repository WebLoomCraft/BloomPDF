// RedactPDF server: serves the built app and holds uploaded PDFs temporarily.
// No dependencies beyond Node 20+. Run with: node server/index.mjs
//
// Storage rules
//  - Each PDF may be at most MAX_FILE_MB (default 500).
//  - A document and all of its versions are deleted after IDLE_MINUTES (default 30) without activity.
//  - Files are encrypted on disk (AES-256-GCM). Keys and all metadata live only in this process's memory,
//    so a restart makes leftovers unreadable, and leftovers are removed at startup.
//  - A document can only be reached with the session cookie that created it.
import http from 'node:http';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';

const MB = 1024 * 1024;
const num = (name, fallback) => {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v > 0 ? v : fallback;
};

const PORT = num('PORT', 8080);
const HOST = process.env.HOST || '0.0.0.0';
const MAX_FILE = Math.floor(num('MAX_FILE_MB', 500) * MB);
const MAX_SESSION = Math.floor(num('MAX_SESSION_MB', 3000) * MB);
const MAX_TOTAL = Math.floor(num('MAX_TOTAL_MB', 20000) * MB);
const IDLE_MS = num('IDLE_MINUTES', 30) * 60_000;
const SWEEP_MS = Math.min(30_000, Math.max(250, IDLE_MS / 10));
const FORCE_SECURE = process.env.SECURE_COOKIES === '1';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');
// Always a dedicated subfolder, because it is emptied at startup and shutdown.
const STORE = path.join(process.env.DATA_DIR || os.tmpdir(), 'redactpdf-temp-files');

/** sid -> { docs: Map<id, doc> } */
const sessions = new Map();
let totalBytes = 0;
let reservedBytes = 0;

const log = (event, detail = '') => console.log(`${new Date().toISOString()} ${event} ${detail}`.trim());
const token = (n = 32) => crypto.randomBytes(n).toString('base64url');

class HttpError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

// ---------- documents ----------

const docBytes = doc => doc.versions.reduce((s, v) => s + v.size, 0);
const sessionBytes = s => [...s.docs.values()].reduce((t, d) => t + docBytes(d), 0);
const touch = doc => { doc.lastActivity = Date.now(); };

// Past its time counts as gone right away, even if the next sweep has not removed the files yet.
const expired = doc => doc.inFlight === 0 && Date.now() - doc.lastActivity >= IDLE_MS;

const publicDoc = doc => ({
  id: doc.id,
  name: doc.name,
  createdAt: doc.createdAt,
  expiresInMs: Math.max(0, doc.lastActivity + IDLE_MS - Date.now()),
  versions: doc.versions.map(({ n, action, detail, size, createdAt }) => ({ n, action, detail, size, createdAt })),
});

async function removeVersionFile(v) {
  totalBytes -= v.size;
  v.key.fill(0);
  await fsp.rm(v.file, { force: true });
}

async function removeDoc(session, doc, reason) {
  if (!session.docs.delete(doc.id)) return;
  doc.deleted = true;
  await Promise.all(doc.versions.map(removeVersionFile));
  await fsp.rm(doc.dir, { recursive: true, force: true });
  log('deleted', `doc=${doc.id.slice(0, 8)} versions=${doc.versions.length} reason=${reason}`);
}

async function sweep() {
  for (const [sid, session] of sessions) {
    for (const doc of [...session.docs.values()]) {
      if (expired(doc)) await removeDoc(session, doc, 'idle');
    }
    if (session.docs.size === 0 && session.uploads === 0) sessions.delete(sid);
  }
}

/** Streams a request body to an encrypted file, enforcing the size limit and checking it is a PDF. */
async function storeBody(req, session, dir) {
  const declared = Number(req.headers['content-length']);
  const tooBig = () => new HttpError(413, 'too_large', `This file is larger than the ${Math.round(MAX_FILE / MB)} MB limit.`);
  if (Number.isFinite(declared) && declared > MAX_FILE) throw tooBig();
  const reserve = Number.isFinite(declared) ? declared : MAX_FILE;
  if (sessionBytes(session) + session.reserved + reserve > MAX_SESSION) {
    throw new HttpError(507, 'session_full', 'Your temporary storage is full. Delete a file or some older versions, then try again.');
  }
  if (totalBytes + reservedBytes + reserve > MAX_TOTAL) {
    throw new HttpError(507, 'server_full', 'The server is out of temporary space. Try again in a few minutes.');
  }

  session.reserved += reserve;
  reservedBytes += reserve;
  const file = path.join(dir, token(12));
  const key = crypto.randomBytes(32);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  let size = 0;
  let head = Buffer.alloc(0);
  let checked = false;
  const isPdf = () => head.subarray(0, 1024).includes('%PDF-');
  const notPdf = () => new HttpError(415, 'not_pdf', 'This file is not a PDF.');
  const guard = new Transform({
    transform(chunk, _enc, cb) {
      size += chunk.length;
      if (size > MAX_FILE) return cb(tooBig());
      if (!checked) {
        head = Buffer.concat([head, chunk]);
        if (head.length >= 1024) {
          if (!isPdf()) return cb(notPdf());
          checked = true;
          head = Buffer.alloc(0);
        }
      }
      cb(null, chunk);
    },
    flush(cb) { cb(!checked && !isPdf() ? notPdf() : null); },
  });

  try {
    await fsp.mkdir(dir, { recursive: true, mode: 0o700 });
    // destroyOnReturn: false keeps the connection open after a refusal, so the reason can still be sent.
    await pipeline(req.iterator({ destroyOnReturn: false }), guard, cipher, fs.createWriteStream(file, { mode: 0o600 }));
    totalBytes += size;
    return { file, key, iv, tag: cipher.getAuthTag(), size };
  } catch (err) {
    await fsp.rm(file, { force: true });
    throw err;
  } finally {
    session.reserved -= reserve;
    reservedBytes -= reserve;
  }
}

const decode = (value, max) => {
  if (typeof value !== 'string') return '';
  // eslint-disable-next-line no-control-regex
  try { return decodeURIComponent(value).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max); } catch { return ''; }
};

function addVersion(doc, stored, action, detail) {
  const v = { ...stored, n: doc.nextN++, action, detail, createdAt: Date.now() };
  doc.versions.push(v);
  touch(doc);
  return v;
}

// ---------- http ----------

let indexHtml = null;
let indexGzip = null;
let csp = '';

function loadIndex() {
  const file = path.join(DIST, 'index.html');
  if (!fs.existsSync(file)) return false;
  indexHtml = fs.readFileSync(file);
  indexGzip = zlib.gzipSync(indexHtml);
  // The build inlines its script into index.html, so allow exactly that script by hash.
  const hashes = [...indexHtml.toString('utf8').matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)]
    .filter(m => m[1].length)
    .map(m => `'sha256-${crypto.createHash('sha256').update(m[1]).digest('base64')}'`);
  csp = [
    "default-src 'self'",
    `script-src 'self' 'wasm-unsafe-eval' ${hashes.join(' ')}`.trim(),
    "worker-src 'self' blob:",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join('; ');
  return true;
}

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.wasm': 'application/wasm', '.json': 'application/json', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.ttf': 'font/ttf', '.txt': 'text/plain; charset=utf-8',
};

const send = (res, status, body) => {
  const json = JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(json), 'Cache-Control': 'no-store' });
  res.end(json);
};

const sidOf = req => /(?:^|;\s*)rpdf_sid=([\w-]{43})(?:;|$)/.exec(req.headers.cookie || '')?.[1];

function openSession(req, res) {
  let sid = sidOf(req);
  if (!sid || !sessions.has(sid)) {
    sid = token();
    sessions.set(sid, { docs: new Map(), reserved: 0, uploads: 0 });
    const secure = FORCE_SECURE || req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
    res.setHeader('Set-Cookie', `rpdf_sid=${sid}; Path=/; HttpOnly; SameSite=Strict${secure}`);
  }
  return sessions.get(sid);
}

function findDoc(req, id) {
  const session = sessions.get(sidOf(req));
  const doc = session?.docs.get(id);
  if (!doc || expired(doc)) throw new HttpError(404, 'gone', 'This file is no longer on the server. Files are deleted after a period without activity.');
  return { session, doc };
}

const findVersion = (doc, n) => {
  const v = doc.versions.find(x => x.n === Number(n));
  if (!v) throw new HttpError(404, 'no_version', 'That version no longer exists.');
  return v;
};

function downloadName(doc, v) {
  const base = doc.name.replace(/\.pdf$/i, '');
  return v.n === 1 ? `${base}.pdf` : `${base} (version ${v.n}).pdf`;
}

async function sendVersion(res, doc, v) {
  const name = downloadName(doc, v);
  const ascii = name.replace(/[^\x20-\x7e]|["\\%]/g, '_');
  const decipher = crypto.createDecipheriv('aes-256-gcm', v.key, v.iv);
  decipher.setAuthTag(v.tag);
  res.writeHead(200, {
    'Content-Type': 'application/pdf',
    'Content-Length': v.size,
    'Cache-Control': 'no-store',
    'Content-Disposition': `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name).replace(/['()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase())}`,
  });
  doc.inFlight++;
  touch(doc);
  try {
    await pipeline(fs.createReadStream(v.file), decipher, res);
  } finally {
    doc.inFlight--;
    touch(doc);
  }
}

async function api(req, res, url) {
  const parts = url.pathname.split('/').filter(Boolean).slice(1);
  const { method } = req;
  // Browsers only allow this header on same-origin requests, which blocks cross-site form posts.
  if (method !== 'GET' && req.headers['x-redactpdf'] !== '1') throw new HttpError(403, 'forbidden', 'Request blocked.');

  if (parts[0] === 'health' && method === 'GET') {
    return send(res, 200, { service: 'redactpdf', maxFileBytes: MAX_FILE, idleMs: IDLE_MS });
  }

  if (parts[0] === 'session' && method === 'DELETE') {
    const session = sessions.get(sidOf(req));
    if (session) for (const doc of [...session.docs.values()]) await removeDoc(session, doc, 'user');
    return send(res, 200, { ok: true });
  }

  if (parts[0] !== 'documents') throw new HttpError(404, 'not_found', 'Not found.');

  if (parts.length === 1) {
    if (method === 'GET') {
      // Listing is polled by the page, so it deliberately does not count as activity.
      const session = sessions.get(sidOf(req));
      return send(res, 200, { documents: session ? [...session.docs.values()].filter(d => !expired(d)).map(publicDoc) : [] });
    }
    if (method === 'POST') {
      const session = openSession(req, res);
      const id = token(24);
      const dir = path.join(STORE, id);
      session.uploads++;
      try {
        const stored = await storeBody(req, session, dir);
        const doc = {
          id, dir, name: decode(req.headers['x-file-name'], 200) || 'document.pdf',
          createdAt: Date.now(), lastActivity: Date.now(), versions: [], nextN: 1, inFlight: 0, deleted: false,
        };
        addVersion(doc, stored, decode(req.headers['x-action'], 120) || 'Uploaded', decode(req.headers['x-detail'], 400));
        session.docs.set(id, doc);
        log('stored', `doc=${id.slice(0, 8)} bytes=${stored.size}`);
        return send(res, 201, publicDoc(doc));
      } catch (err) {
        await fsp.rm(dir, { recursive: true, force: true });
        throw err;
      } finally { session.uploads--; }
    }
  }

  if (parts.length >= 2) {
    const { session, doc } = findDoc(req, parts[1]);
    const [, , sub, n, leaf] = parts;

    if (!sub && method === 'DELETE') { await removeDoc(session, doc, 'user'); return send(res, 200, { ok: true }); }
    if (sub === 'touch' && method === 'POST') { touch(doc); return send(res, 200, publicDoc(doc)); }

    if (sub === 'versions') {
      if (!n && method === 'POST') {
        doc.inFlight++;
        touch(doc);
        try {
          const stored = await storeBody(req, session, doc.dir);
          if (doc.deleted) { // deleted by the user while this upload was running
            await removeVersionFile(stored);
            await fsp.rm(doc.dir, { recursive: true, force: true });
            throw new HttpError(404, 'gone', 'This file was deleted.');
          }
          addVersion(doc, stored, decode(req.headers['x-action'], 120) || 'Edited', decode(req.headers['x-detail'], 400));
          return send(res, 201, publicDoc(doc));
        } finally { doc.inFlight--; }
      }
      if (n && leaf === 'file' && method === 'GET') return sendVersion(res, doc, findVersion(doc, n));
      if (n && leaf === 'restore' && method === 'POST') {
        const from = findVersion(doc, n);
        if (sessionBytes(session) + session.reserved + from.size > MAX_SESSION || totalBytes + reservedBytes + from.size > MAX_TOTAL) {
          throw new HttpError(507, 'session_full', 'Your temporary storage is full. Delete a file or some older versions, then try again.');
        }
        const file = path.join(doc.dir, token(12));
        doc.inFlight++;
        totalBytes += from.size;
        try {
          const copy = { file, key: Buffer.from(from.key), iv: from.iv, tag: from.tag, size: from.size };
          await fsp.copyFile(from.file, file);
          addVersion(doc, copy, `Restored version ${from.n}`, from.action);
        } catch (err) { totalBytes -= from.size; throw err; } finally { doc.inFlight--; }
        return send(res, 201, publicDoc(doc));
      }
      if (n && !leaf && method === 'DELETE') {
        const v = findVersion(doc, n);
        if (v === doc.versions.at(-1)) throw new HttpError(409, 'current', 'The current version cannot be deleted. Delete the whole file instead.');
        doc.versions = doc.versions.filter(x => x !== v);
        await removeVersionFile(v);
        touch(doc);
        return send(res, 200, publicDoc(doc));
      }
    }
  }
  throw new HttpError(404, 'not_found', 'Not found.');
}

async function statics(req, res, url) {
  if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'method', 'Method not allowed.');
  let rel;
  try { rel = decodeURIComponent(url.pathname); } catch { throw new HttpError(400, 'bad_path', 'Bad path.'); }
  const file = path.join(DIST, path.normalize(rel));
  if (rel !== '/' && rel !== '/index.html') {
    const stat = file.startsWith(DIST + path.sep) ? await fsp.stat(file).catch(() => null) : null;
    if (!stat?.isFile()) throw new HttpError(404, 'not_found', 'Not found.');
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Content-Length': stat.size, 'Cache-Control': 'public, max-age=86400' });
    if (req.method === 'HEAD') return res.end();
    return pipeline(fs.createReadStream(file), res);
  }
  if (!indexHtml && !loadIndex()) throw new HttpError(503, 'not_built', 'The app is not built yet. Run "npm run build" first.');
  const gz = /\bgzip\b/.test(req.headers['accept-encoding'] || '');
  const body = gz ? indexGzip : indexHtml;
  res.writeHead(200, { 'Content-Type': MIME['.html'], 'Content-Length': body.length, 'Cache-Control': 'no-cache', Vary: 'Accept-Encoding', ...(gz ? { 'Content-Encoding': 'gzip' } : {}) });
  res.end(req.method === 'HEAD' ? undefined : body);
}

const server = http.createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  if (csp) res.setHeader('Content-Security-Policy', csp);
  try {
    const url = new URL(req.url, 'http://localhost');
    await (url.pathname.startsWith('/api/') ? api(req, res, url) : statics(req, res, url));
  } catch (err) {
    if (!(err instanceof HttpError) && err?.code !== 'ERR_STREAM_PREMATURE_CLOSE' && err?.code !== 'ECONNRESET') log('error', err?.stack || String(err));
    if (res.headersSent || res.destroyed) return res.destroy();
    const status = err instanceof HttpError ? err.status : 500;
    if (!req.complete) {
      // Refused mid-upload: answer now, discard what is still arriving, and hang up if it goes on too long.
      req.resume();
      const cut = setTimeout(() => req.destroy(), 30_000);
      cut.unref();
      req.once('close', () => clearTimeout(cut));
    }
    send(res, status, { error: err.code && err instanceof HttpError ? err.code : 'server', message: err instanceof HttpError ? err.message : 'Something went wrong on the server. Try again.' });
  }
});

server.requestTimeout = 2 * 60 * 60_000; // a 500 MB upload can take a long time on a slow line
server.setTimeout(2 * 60_000); // but drop connections that send nothing for two minutes

await fsp.rm(STORE, { recursive: true, force: true });
await fsp.mkdir(STORE, { recursive: true, mode: 0o700 });
loadIndex();
let sweeping = false;
const timer = setInterval(async () => {
  if (sweeping) return;
  sweeping = true;
  try { await sweep(); } catch (err) { log('error', err?.stack || String(err)); } finally { sweeping = false; }
}, SWEEP_MS);

server.listen(PORT, HOST, () => log('listening', `http://${HOST}:${server.address().port} max=${MAX_FILE / MB}MB idle=${IDLE_MS / 60_000}min`));

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    clearInterval(timer);
    fs.rmSync(STORE, { recursive: true, force: true });
    log('stopped', 'temporary files removed');
    process.exit(0);
  });
}
