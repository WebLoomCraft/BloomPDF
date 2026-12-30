#!/usr/bin/env node
/**
 * ClearPacket temporary-workspace server.
 *
 * Zero npm dependencies — only Node built-ins. It does two things:
 *   1. Serves the compiled static app from ./dist.
 *   2. Offers an OPTIONAL, short-lived, encrypted file workspace under /api.
 *
 * Guarantees (each is covered by tests/server.test.mjs):
 *   - Hard cap per workspace (default 500 MB, versions included).
 *   - Everything is deleted after 30 minutes of inactivity (default), when the
 *     operator wipes the session, when the tab closes, and on every boot.
 *   - Files are encrypted at rest with AES-256-GCM. The key exists only in this
 *     process's memory, so a restart makes any leftover bytes unreadable.
 *   - File names live only in memory — never on disk, never in logs.
 *   - No cookies, no database, no third-party calls, no access logs.
 */
import http from "node:http";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const MB = 1024 * 1024;

export function loadConfig(overrides = {}) {
  const e = process.env;
  const cfg = {
    port: Number(e.PORT ?? 8080),
    host: e.HOST ?? "0.0.0.0",
    maxBytes: Number(e.CP_MAX_BYTES ?? 500 * MB),
    idleMs: Number(e.CP_IDLE_MS ?? 30 * 60 * 1000),
    sweepMs: Number(e.CP_SWEEP_MS ?? 15 * 1000),
    maxWorkspaces: Number(e.CP_MAX_WORKSPACES ?? 100),
    maxFilesPerWorkspace: Number(e.CP_MAX_FILES ?? 200),
    maxVersionsPerFile: Number(e.CP_MAX_VERSIONS ?? 500),
    dataDir: e.CP_DATA_DIR ?? path.join(os.tmpdir(), "clearpacket-data"),
    distDir: e.CP_DIST_DIR ?? path.resolve(here, "../dist"),
    ...overrides,
  };
  cfg.distDir = path.resolve(cfg.distDir);
  return cfg;
}

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const CSP =
  "default-src 'self'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; media-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; connect-src 'self' blob: data:; worker-src 'self' blob:; child-src 'self' blob:; manifest-src 'self'; frame-ancestors 'none'";

const SEC_HEADERS = {
  "Content-Security-Policy": CSP,
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Permissions-Policy": "geolocation=(), camera=(), microphone=(), usb=(), payment=(), interest-cohort=()",
};

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
  ".wasm": "application/wasm",
  ".woff2": "font/woff2",
};

/**
 * The stored MIME type is echoed back as Content-Type on download, so only a plain
 * `type/subtype` is accepted, and never one a browser would render as an active document.
 */
function safeMime(raw) {
  const m = String(raw).trim().toLowerCase().slice(0, 100);
  if (!/^[a-z0-9][a-z0-9.+-]*\/[a-z0-9][a-z0-9.+-]*$/.test(m)) return "application/octet-stream";
  if (/html|xml|javascript|ecmascript|svg/.test(m)) return "application/octet-stream";
  return m;
}

export async function startServer(overrides = {}) {
  const cfg = loadConfig(overrides);

  // Boot-time sweep: nothing from a previous run may survive.
  await fsp.mkdir(cfg.dataDir, { recursive: true, mode: 0o700 });
  for (const entry of await fsp.readdir(cfg.dataDir)) {
    await fsp.rm(path.join(cfg.dataDir, entry), { recursive: true, force: true });
  }

  /** token -> workspace */
  const workspaces = new Map();
  /** one-time download tickets */
  const tickets = new Map();

  const now = () => Date.now();
  const rid = (n = 12) => crypto.randomBytes(n).toString("base64url");
  const limitMb = () => Math.round(cfg.maxBytes / MB);

  function meta(ws) {
    return {
      usedBytes: ws.bytes,
      maxBytes: cfg.maxBytes,
      idleMs: cfg.idleMs,
      expiresAt: ws.lastActivity + cfg.idleMs,
      serverTime: now(),
    };
  }

  function viewFile(f) {
    return {
      id: f.id,
      name: f.name,
      mime: f.mime,
      createdAt: f.createdAt,
      current: f.current,
      versions: f.versions.map((v) => ({
        n: v.n,
        label: v.label,
        tool: v.tool,
        at: v.at,
        size: v.size,
        applied: v.applied,
      })),
    };
  }

  async function destroyWorkspace(ws) {
    if (!workspaces.delete(ws.token)) return;
    for (const [t, rec] of tickets) if (rec.ws === ws) tickets.delete(t);
    ws.key.fill(0);
    await fsp.rm(ws.dir, { recursive: true, force: true }).catch(() => {});
  }

  const sweeper = setInterval(() => {
    const t = now();
    for (const ws of [...workspaces.values()]) {
      if (t - ws.lastActivity > cfg.idleMs) void destroyWorkspace(ws);
    }
    for (const [k, tk] of tickets) if (tk.expires < t) tickets.delete(k);
  }, cfg.sweepMs);
  sweeper.unref();

  function auth(req, { touch = true } = {}) {
    const token = String(req.headers["x-cp-token"] ?? "");
    const ws = workspaces.get(token);
    if (!ws) throw new HttpError(401, "Workspace expired or not found. It was deleted after inactivity.");
    if (now() - ws.lastActivity > cfg.idleMs) {
      void destroyWorkspace(ws);
      throw new HttpError(401, "Workspace expired after inactivity and was deleted.");
    }
    if (touch) ws.lastActivity = now();
    return ws;
  }

  function withLock(ws, fn) {
    const p = ws.lock.then(fn);
    ws.lock = p.catch(() => {});
    return p;
  }

  function send(res, status, body) {
    const data = Buffer.from(JSON.stringify(body));
    res.writeHead(status, {
      ...SEC_HEADERS,
      "Content-Type": "application/json; charset=utf-8",
      "Content-Length": data.length,
      "Cache-Control": "no-store",
    });
    res.end(data);
  }

  const header = (req, name, fallback = "") => {
    const raw = req.headers[name];
    if (raw === undefined) return fallback;
    try {
      return decodeURIComponent(String(raw));
    } catch {
      return fallback;
    }
  };

  /** Stream a request body to disk through AES-256-GCM, enforcing the workspace cap. */
  async function receive(req, ws, dest) {
    const remaining = cfg.maxBytes - ws.bytes;
    const declared = Number(req.headers["content-length"] ?? 0);
    let overflow = declared > remaining;
    let size = 0;
    let drained = 0;
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv("aes-256-gcm", ws.key, iv);
    let fh = null;
    try {
      if (!overflow) {
        fh = await fsp.open(dest, "wx", 0o600);
        await fh.write(iv);
      }
      for await (const chunk of req) {
        if (!overflow) {
          size += chunk.length;
          if (size > remaining) {
            overflow = true;
            await fh.close();
            fh = null;
            await fsp.rm(dest, { force: true });
          } else {
            const enc = cipher.update(chunk);
            if (enc.length) await fh.write(enc);
            continue;
          }
        }
        // Over quota: keep draining (discarding) so the 413 reaches the client intact.
        drained += chunk.length;
        if (drained > cfg.maxBytes * 2 + 16 * MB) {
          req.destroy();
          break;
        }
      }
      if (overflow) {
        throw new HttpError(
          413,
          `This upload would exceed the ${limitMb()} MB temporary workspace limit (${Math.max(0, Math.round(remaining / MB))} MB free).`,
        );
      }
      if (size === 0) throw new HttpError(400, "Empty file.");
      await fh.write(Buffer.concat([cipher.final(), cipher.getAuthTag()]));
      await fh.close();
      fh = null;
      return size;
    } catch (err) {
      if (fh) await fh.close().catch(() => {});
      await fsp.rm(dest, { force: true }).catch(() => {});
      throw err;
    }
  }

  async function streamVersion(res, ws, v, { filename, mime }) {
    const st = await fsp.stat(v.path);
    const fh = await fsp.open(v.path, "r");
    const iv = Buffer.alloc(12);
    const tag = Buffer.alloc(16);
    try {
      await fh.read(iv, 0, 12, 0);
      await fh.read(tag, 0, 16, st.size - 16);
    } finally {
      await fh.close();
    }
    const decipher = crypto.createDecipheriv("aes-256-gcm", ws.key, iv);
    decipher.setAuthTag(tag);
    const rs = fs.createReadStream(v.path, { start: 12, end: st.size - 17 });
    const ascii = filename.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
    res.writeHead(200, {
      ...SEC_HEADERS,
      "Content-Type": mime,
      "Content-Length": v.size,
      "Cache-Control": "no-store",
      "Content-Disposition": `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`,
    });
    try {
      await pipeline(rs, decipher, res);
    } catch {
      res.destroy();
    }
  }

  const getFile = (ws, id) => {
    const f = ws.files.get(id);
    if (!f) throw new HttpError(404, "File not found.");
    return f;
  };
  const getVersion = (f, n) => {
    const v = f.versions.find((x) => x.n === n);
    if (!v) throw new HttpError(404, "Version not found.");
    return v;
  };

  async function removeVersionFile(ws, v) {
    ws.bytes = Math.max(0, ws.bytes - v.size);
    await fsp.rm(v.path, { force: true }).catch(() => {});
  }

  async function route(req, res, p) {
    const m = req.method;

    if (p === "/api/health" && m === "GET") {
      return send(res, 200, { ok: true, service: "clearpacket", maxBytes: cfg.maxBytes, idleMs: cfg.idleMs });
    }

    if (p === "/api/session") {
      if (m === "POST") {
        if (workspaces.size >= cfg.maxWorkspaces) throw new HttpError(503, "The server is at capacity. Try again shortly.");
        const id = rid(6);
        const token = rid(32);
        const dir = path.join(cfg.dataDir, id);
        await fsp.mkdir(dir, { mode: 0o700 });
        const ws = {
          id,
          token,
          dir,
          key: crypto.randomBytes(32),
          lastActivity: now(),
          bytes: 0,
          files: new Map(),
          lock: Promise.resolve(),
        };
        workspaces.set(token, ws);
        return send(res, 201, { token, files: [], ...meta(ws) });
      }
      if (m === "GET") {
        const ws = auth(req, { touch: false });
        return send(res, 200, { files: [...ws.files.values()].map(viewFile), ...meta(ws) });
      }
      if (m === "DELETE") {
        const ws = auth(req, { touch: false });
        await destroyWorkspace(ws);
        return send(res, 200, { ok: true });
      }
    }

    if (p === "/api/session/touch" && m === "POST") {
      const ws = auth(req);
      return send(res, 200, meta(ws));
    }

    let mm;

    if ((mm = p.match(/^\/api\/files\/([\w-]+)$/)) && m === "DELETE") {
      const ws = auth(req);
      const f = getFile(ws, mm[1]);
      await withLock(ws, async () => {
        for (const v of f.versions) await removeVersionFile(ws, v);
        ws.files.delete(f.id);
      });
      return send(res, 200, { ok: true, ...meta(ws) });
    }

    if ((mm = p.match(/^\/api\/files\/([\w-]+)\/versions$/)) && m === "POST") {
      const ws = auth(req);
      const result = await withLock(ws, async () => {
        const f = getFile(ws, mm[1]);
        if (f.versions.length >= cfg.maxVersionsPerFile) throw new HttpError(409, "Version limit reached for this file.");
        let n = Number.parseInt(String(req.headers["x-version-n"] ?? ""), 10);
        if (!Number.isInteger(n) || n < 1 || f.versions.some((v) => v.n === n)) n = f.nextN;
        const dest = path.join(ws.dir, `${rid(16)}.bin`);
        const size = await receive(req, ws, dest);
        ws.bytes += size;
        f.nextN = Math.max(f.nextN, n + 1);
        const applied = String(req.headers["x-applied"] ?? "1") !== "0";
        f.versions.push({
          n,
          label: header(req, "x-label", "Edit").slice(0, 300),
          tool: header(req, "x-tool", "edit").slice(0, 40),
          at: now(),
          size,
          applied,
          path: dest,
        });
        if (applied) f.current = n;
        return { f, n };
      });
      return send(res, 201, { file: viewFile(result.f), n: result.n, ...meta(ws) });
    }

    if ((mm = p.match(/^\/api\/files\/([\w-]+)\/versions\/(\d+)$/)) && m === "DELETE") {
      const ws = auth(req);
      await withLock(ws, async () => {
        const f = getFile(ws, mm[1]);
        const n = Number(mm[2]);
        const v = getVersion(f, n);
        if (f.current === n) throw new HttpError(409, "The current version cannot be deleted.");
        f.versions = f.versions.filter((x) => x.n !== n);
        await removeVersionFile(ws, v);
      });
      return send(res, 200, { ok: true, ...meta(ws) });
    }

    if ((mm = p.match(/^\/api\/files\/([\w-]+)\/versions\/(\d+)\/raw$/)) && m === "GET") {
      const ws = auth(req);
      const f = getFile(ws, mm[1]);
      const v = getVersion(f, Number(mm[2]));
      return streamVersion(res, ws, v, {
        filename: `download-v${v.n}`,
        mime: v.n === 1 ? f.mime : "application/pdf",
      });
    }

    if ((mm = p.match(/^\/api\/files\/([\w-]+)\/versions\/(\d+)\/ticket$/)) && m === "POST") {
      const ws = auth(req);
      const f = getFile(ws, mm[1]);
      getVersion(f, Number(mm[2]));
      const ticket = rid(24);
      tickets.set(ticket, {
        ws,
        fileId: f.id,
        n: Number(mm[2]),
        name: header(req, "x-download-name", `${f.name}`).slice(0, 200),
        expires: now() + 60_000,
      });
      return send(res, 200, { url: `/api/dl/${ticket}` });
    }

    if ((mm = p.match(/^\/api\/dl\/([\w-]+)$/)) && m === "GET") {
      const tk = tickets.get(mm[1]);
      tickets.delete(mm[1]); // single use
      if (!tk || tk.expires < now() || !workspaces.has(tk.ws.token)) {
        throw new HttpError(410, "This download link has expired. Request a new one.");
      }
      tk.ws.lastActivity = now();
      const f = getFile(tk.ws, tk.fileId);
      const v = getVersion(f, tk.n);
      return streamVersion(res, tk.ws, v, { filename: tk.name, mime: v.n === 1 ? f.mime : "application/pdf" });
    }

    throw new HttpError(404, "Unknown endpoint.");
  }

  async function serveStatic(req, res, pathname) {
    if (req.method !== "GET" && req.method !== "HEAD") throw new HttpError(405, "Method not allowed.");
    let rel;
    try {
      rel = decodeURIComponent(pathname);
    } catch {
      throw new HttpError(400, "Bad path.");
    }
    let file = path.normalize(path.join(cfg.distDir, rel));
    if (file !== cfg.distDir && !file.startsWith(cfg.distDir + path.sep)) throw new HttpError(403, "Forbidden.");
    let st = await fsp.stat(file).catch(() => null);
    if (st?.isDirectory()) {
      file = path.join(file, "index.html");
      st = await fsp.stat(file).catch(() => null);
    }
    if (!st) {
      if (path.extname(rel)) throw new HttpError(404, "Not found.");
      file = path.join(cfg.distDir, "index.html");
      st = await fsp.stat(file).catch(() => null);
    }
    if (!st) {
      res.writeHead(503, { "Content-Type": "text/plain; charset=utf-8" });
      return res.end("ClearPacket build not found. Run `npm run build` before starting the server.");
    }
    const ext = path.extname(file).toLowerCase();
    const shell = ext === ".html" || path.basename(file) === "sw.js";
    res.writeHead(200, {
      ...SEC_HEADERS,
      "Content-Type": TYPES[ext] ?? "application/octet-stream",
      "Content-Length": st.size,
      "Cache-Control": shell ? "no-cache" : "public, max-age=3600",
    });
    if (req.method === "HEAD") return res.end();
    await pipeline(fs.createReadStream(file), res);
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://localhost");
      if (url.pathname.startsWith("/api/")) {
        const p = url.pathname;
        // POST /api/files is handled here so the upload helper can return the new record.
        if (p === "/api/files" && req.method === "POST") {
          const ws = auth(req);
          const rec = await withLock(ws, async () => {
            if (ws.files.size >= cfg.maxFilesPerWorkspace) throw new HttpError(409, "Too many files in this workspace.");
            const dest = path.join(ws.dir, `${rid(16)}.bin`);
            const size = await receive(req, ws, dest);
            ws.bytes += size;
            const f = {
              id: rid(9),
              name: header(req, "x-file-name", "document").slice(0, 200),
              mime: safeMime(header(req, "x-file-mime", "")),
              createdAt: now(),
              current: 1,
              nextN: 2,
              versions: [{ n: 1, label: "Original upload", tool: "upload", at: now(), size, applied: true, path: dest }],
            };
            ws.files.set(f.id, f);
            return f;
          });
          return send(res, 201, { file: viewFile(rec), ...meta(ws) });
        }
        return await route(req, res, p);
      }
      return await serveStatic(req, res, url.pathname);
    } catch (err) {
      if (res.headersSent) return res.destroy();
      if (err instanceof HttpError) return send(res, err.status, { error: err.message });
      console.error("[clearpacket] internal error:", err?.code ?? err?.message ?? "unknown");
      return send(res, 500, { error: "Internal error." });
    }
  });

  server.requestTimeout = 0; // large uploads over slow links must not be cut off
  server.headersTimeout = 60_000;
  server.keepAliveTimeout = 5_000;

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(cfg.port, cfg.host, resolve);
  });

  return {
    server,
    config: cfg,
    port: server.address().port,
    workspaceCount: () => workspaces.size,
    async close() {
      clearInterval(sweeper);
      for (const ws of [...workspaces.values()]) await destroyWorkspace(ws);
      await new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      });
    },
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const app = await startServer();
  const c = app.config;
  console.log(
    `[clearpacket] listening on http://${c.host}:${app.port} · cap ${Math.round(c.maxBytes / MB)} MB · idle delete ${Math.round(c.idleMs / 60000)} min · data dir ${c.dataDir}`,
  );
  const shutdown = async () => {
    await app.close();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}
