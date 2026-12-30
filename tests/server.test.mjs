// Dependency-free tests for the temporary-workspace server.  Run: npm test
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { startServer } from "../server/index.mjs";

const MB = 1024 * 1024;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function boot(over = {}, prepare) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cp-test-"));
  const dataDir = path.join(root, "data");
  const distDir = path.join(root, "dist");
  fs.mkdirSync(distDir, { recursive: true });
  fs.writeFileSync(path.join(distDir, "index.html"), "<!doctype html><title>t</title>");
  prepare?.({ dataDir, distDir });
  const app = await startServer({
    port: 0,
    host: "127.0.0.1",
    dataDir,
    distDir,
    maxBytes: 1 * MB,
    idleMs: 60_000,
    sweepMs: 50,
    ...over,
  });
  const base = `http://127.0.0.1:${app.port}`;
  const call = (p, init = {}, token) =>
    fetch(base + p, { ...init, headers: { ...(token ? { "X-CP-Token": token } : {}), ...(init.headers ?? {}) } });
  const session = async () => (await (await call("/api/session", { method: "POST" })).json()).token;
  const upload = (token, body, name = "claim.pdf") =>
    call("/api/files", { method: "POST", body, headers: { "X-File-Name": encodeURIComponent(name), "X-File-Mime": "application/pdf" } }, token);
  const diskFiles = () => fs.readdirSync(dataDir).flatMap((d) => fs.readdirSync(path.join(dataDir, d)).map((f) => path.join(dataDir, d, f)));
  const done = async () => {
    await app.close();
    fs.rmSync(root, { recursive: true, force: true });
  };
  return { app, base, call, session, upload, diskFiles, dataDir, distDir, done };
}

test("upload → encrypted at rest → versions → downloads → delete", async () => {
  const t = await boot();
  try {
    const health = await (await t.call("/api/health")).json();
    assert.equal(health.service, "clearpacket");
    assert.equal(health.maxBytes, 1 * MB);

    const token = await t.session();
    const marker = "PATIENT-JANE-DOE-SSN-123-45-6789";
    const v1 = Buffer.from(marker.repeat(400));
    const res = await t.upload(token, v1, "jane doe EOB.pdf");
    assert.equal(res.status, 201);
    const { file, usedBytes } = await res.json();
    assert.equal(file.versions.length, 1);
    assert.equal(file.name, "jane doe EOB.pdf");
    assert.equal(usedBytes, v1.length);

    // Nothing readable on disk: no plaintext, no file name.
    const onDisk = t.diskFiles();
    assert.equal(onDisk.length, 1);
    for (const f of onDisk) {
      assert.ok(!fs.readFileSync(f).includes(marker), "plaintext leaked to disk");
      assert.ok(!path.basename(f).toLowerCase().includes("jane"), "file name leaked to disk");
    }

    // Add an edited version.
    const v2 = Buffer.from("EDITED-" + marker.repeat(100));
    const r2 = await t.call(
      `/api/files/${file.id}/versions`,
      { method: "POST", body: v2, headers: { "X-Version-N": "2", "X-Label": encodeURIComponent("Compressed"), "X-Tool": "compress", "X-Applied": "1" } },
      token,
    );
    assert.equal(r2.status, 201);
    const j2 = await r2.json();
    assert.equal(j2.file.current, 2);
    assert.equal(j2.file.versions[1].label, "Compressed");
    assert.equal(j2.usedBytes, v1.length + v2.length);

    // Raw + ticket downloads return exactly the bytes that were stored.
    const raw1 = Buffer.from(await (await t.call(`/api/files/${file.id}/versions/1/raw`, {}, token)).arrayBuffer());
    assert.ok(raw1.equals(v1));
    const tk = await (
      await t.call(`/api/files/${file.id}/versions/2/ticket`, { method: "POST", headers: { "X-Download-Name": encodeURIComponent("out v2.pdf") } }, token)
    ).json();
    const dl = await fetch(t.base + tk.url);
    assert.equal(dl.status, 200);
    assert.match(dl.headers.get("content-disposition"), /attachment/);
    assert.ok(Buffer.from(await dl.arrayBuffer()).equals(v2));
    assert.equal((await fetch(t.base + tk.url)).status, 410, "ticket must be single-use");

    // Current version is protected; older ones can be deleted and free quota.
    assert.equal((await t.call(`/api/files/${file.id}/versions/2`, { method: "DELETE" }, token)).status, 409);
    const del = await (await t.call(`/api/files/${file.id}/versions/1`, { method: "DELETE" }, token)).json();
    assert.equal(del.usedBytes, v2.length);

    // Wipe removes everything immediately.
    assert.equal((await t.call("/api/session", { method: "DELETE" }, token)).status, 200);
    assert.equal((await t.call("/api/session", {}, token)).status, 401);
    assert.equal(t.diskFiles().length, 0);
  } finally {
    await t.done();
  }
});

test("500 MB-style quota is enforced (scaled to 1 MB) and freed on delete", async () => {
  const t = await boot();
  try {
    const token = await t.session();
    const a = await t.upload(token, Buffer.alloc(600 * 1024, 1), "a.pdf");
    assert.equal(a.status, 201);
    const fileA = (await a.json()).file;

    const b = await t.upload(token, Buffer.alloc(600 * 1024, 2), "b.pdf");
    assert.equal(b.status, 413);
    assert.match((await b.json()).error, /limit/i);

    const tooBig = await t.upload(token, Buffer.alloc(1536 * 1024, 3), "huge.pdf");
    assert.equal(tooBig.status, 413);

    const state = await (await t.call("/api/session", {}, token)).json();
    assert.equal(state.files.length, 1);
    assert.equal(state.usedBytes, 600 * 1024, "rejected uploads must not count");
    assert.equal(t.diskFiles().length, 1, "rejected uploads must not leave partial files");

    await t.call(`/api/files/${fileA.id}`, { method: "DELETE" }, token);
    assert.equal((await t.upload(token, Buffer.alloc(600 * 1024, 4), "c.pdf")).status, 201);
  } finally {
    await t.done();
  }
});

test("workspace is deleted after inactivity; activity keeps it alive", async () => {
  const t = await boot({ idleMs: 700 });
  try {
    const token = await t.session();
    assert.equal((await t.upload(token, Buffer.from("x".repeat(2048)))).status, 201);
    assert.equal(t.diskFiles().length, 1);

    // Active for ~1.4 s (twice the idle window) via touch → must survive.
    for (let i = 0; i < 7; i++) {
      await sleep(200);
      assert.equal((await t.call("/api/session/touch", { method: "POST" }, token)).status, 200);
    }
    assert.equal((await t.call("/api/session", {}, token)).status, 200);

    // Now go idle.
    await sleep(1300);
    assert.equal((await t.call("/api/session", {}, token)).status, 401);
    assert.equal(t.app.workspaceCount(), 0);
    assert.equal(t.diskFiles().length, 0, "bytes must be gone from disk after idle expiry");
  } finally {
    await t.done();
  }
});

test("auth is required and leftovers from a previous run are purged on boot", async () => {
  const t = await boot({}, ({ dataDir }) => {
    fs.mkdirSync(path.join(dataDir, "stale-workspace"), { recursive: true });
    fs.writeFileSync(path.join(dataDir, "stale-workspace", "old.bin"), "leftover phi");
  });
  try {
    assert.equal(fs.readdirSync(t.dataDir).length, 0, "stale data must be removed at boot");
    assert.equal((await t.call("/api/session")).status, 401);
    assert.equal((await t.call("/api/session", {}, "not-a-real-token")).status, 401);
    assert.equal((await t.call("/api/files", { method: "POST", body: "x" })).status, 401);
  } finally {
    await t.done();
  }
});

test("static app is served with strict headers; traversal is refused", async () => {
  const t = await boot();
  try {
    const res = await t.call("/");
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-security-policy"), /default-src 'self'/);
    assert.match(res.headers.get("content-security-policy"), /connect-src 'self'/);
    assert.equal(res.headers.get("x-content-type-options"), "nosniff");

    const unknown = await t.call("/api/nope");
    assert.equal(unknown.status, 404);
    assert.equal(unknown.headers.get("cache-control"), "no-store");

    const status = await new Promise((resolve, reject) => {
      http
        .get({ host: "127.0.0.1", port: t.app.port, path: "/..%2f..%2f..%2fetc/passwd" }, (r) => {
          r.resume();
          resolve(r.statusCode);
        })
        .on("error", reject);
    });
    assert.ok(status === 403 || status === 404, `traversal returned ${status}`);
  } finally {
    await t.done();
  }
});

test("a stored MIME type can never make a download render as HTML or script", async () => {
  const t = await boot();
  try {
    const token = await t.session();
    const typeOf = async (mime) => {
      const res = await t.call(
        "/api/files",
        { method: "POST", body: Buffer.from("<script>alert(1)</script>"), headers: { "X-File-Name": "x", "X-File-Mime": mime } },
        token,
      );
      const { file } = await res.json();
      const raw = await t.call(`/api/files/${file.id}/versions/1/raw`, {}, token);
      await raw.arrayBuffer();
      return raw.headers.get("content-type");
    };
    assert.equal(await typeOf("application/pdf"), "application/pdf");
    assert.equal(await typeOf("image/png"), "image/png");
    assert.equal(await typeOf("text/html"), "application/octet-stream");
    assert.equal(await typeOf("image/svg+xml"), "application/octet-stream");
    assert.equal(await typeOf("text/plain; charset=utf-7"), "application/octet-stream");
    assert.equal(await typeOf(""), "application/octet-stream");
  } finally {
    await t.done();
  }
});
