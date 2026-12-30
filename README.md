# ClearPacket — PDF toolkit for medical billing

Open-source (MIT) PDF editor for billing agencies handling PHI. All PDF processing — merge, split, organize,
compress, convert, stamp, annotate, **true** redaction, form flattening, metadata scrubbing, AES encryption,
PHI scan — runs in the browser with pdf-lib and pdf.js. Nothing needs a server to work.

> No web application is "HIPAA certified". See [SECURITY.md](SECURITY.md) for the threat model and the
> responsibilities that remain with your agency.

## Two storage modes

| | **Browser RAM only** (default on static hosts) | **Temporary server workspace** (when the Node server is running) |
| --- | --- | --- |
| Where documents live | This tab's memory | Browser memory **+** an encrypted copy on your own server |
| Uploaded bytes | 0 | Up to **500 MB** per workspace, all versions included |
| Auto-delete | Inactivity timer (5–30 min), tab close, *Clear Session & Wipe Memory* | **30 minutes of inactivity**, tab close, *Clear Session & Wipe Memory*, server restart |
| Encryption at rest | n/a | AES-256-GCM, key held only in server memory |

The mode switch sits above the upload box. It is locked while documents are loaded; wipe the session to change it.

## Version history

Every change is saved as a new numbered version — nothing is overwritten:

* **Replace** edits (organize, compress, stamp, annotate, redact, flatten, scrub, restore) become the new working copy.
* **Export copies** (split extracts, encrypted copies) are stored as downloadable versions without replacing the working copy.
* **New documents** (merge, images/DOCX/CSV/TXT → PDF) appear as new files with their own history.

The **Version history** page (top bar) shows, per document: a timeline with label, tool, time, size and size change,
where the bytes live, and buttons to **Download**, **Preview**, **Restore** (as a new version) or **Delete**. It also has
the workspace meter and a live auto-delete countdown, a full activity log (uploads, edits, exports, downloads, deletions)
and the application release notes.

The file list on every screen has one-click **Download edited** / **Original** buttons.

## Run it

```bash
npm ci
npm run build                 # → dist/index.html (single file, every asset inlined)
node server/index.mjs         # static app + temporary workspace on http://localhost:8080
```

Static-only hosting (Netlify, S3, nginx, `npx serve dist`) also works; the app detects that `/api` is missing and runs in
browser-RAM mode.

### Docker

```bash
docker compose up --build     # read-only root FS, /data on tmpfs (encrypted bytes never touch disk)
# or static-only, local mode:
docker build -f Dockerfile.static -t clearpacket-static .
```

### Configuration (environment variables)

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` / `HOST` | `8080` / `0.0.0.0` | Listen address |
| `CP_MAX_BYTES` | `524288000` (500 MB) | Per-workspace cap, versions included |
| `CP_IDLE_MS` | `1800000` (30 min) | Inactivity before the whole workspace is deleted |
| `CP_SWEEP_MS` | `15000` | How often the expiry sweeper runs |
| `CP_MAX_WORKSPACES` | `100` | Concurrent workspaces |
| `CP_DATA_DIR` | `$TMPDIR/clearpacket-data` | Scratch directory (emptied at boot). Use a tmpfs. |
| `CP_DIST_DIR` | `./dist` | Compiled app to serve |

Put TLS in front of the server (reverse proxy / load balancer) — uploads must never cross a network unencrypted.

### Temporary-workspace API

All endpoints are same-origin and send `Cache-Control: no-store`. The token is a 256-bit random secret in `X-CP-Token`.

| Method & path | Purpose |
| --- | --- |
| `GET /api/health` | Capability probe (used by the UI to enable server mode) |
| `POST /api/session` | Create a workspace → `{ token, … }` |
| `GET /api/session` | State: files, versions, usage, expiry (does **not** extend the timer) |
| `POST /api/session/touch` | Record activity (extends the timer) |
| `DELETE /api/session` | Delete the workspace now |
| `POST /api/files` | Upload original (raw body, `X-File-Name`) → v1 |
| `POST /api/files/:id/versions` | Add a version (`X-Version-N`, `X-Label`, `X-Tool`, `X-Applied`) |
| `GET /api/files/:id/versions/:n/raw` | Stream a decrypted version |
| `POST /api/files/:id/versions/:n/ticket` | One-time 60 s download URL → `GET /api/dl/:ticket` |
| `DELETE /api/files/:id[/versions/:n]` | Delete a file / one non-current version |

## Tests

```bash
npm test                    # server: quota, encryption at rest, versions, idle expiry, boot purge, headers
                            # engine: redaction leaks, removed pages, hidden data, mark placement, forms, passwords
npx tsc --noEmit && npm run build
```

## Layout

```
server/index.mjs        zero-dependency static + workspace server
src/state/session.tsx   documents, versions, server mirror, inactivity & expiry sync
src/lib/publisher.ts    every tool publishes its result here → becomes a version
src/lib/pdfHygiene.ts   used by every save: strips identity, deletes leftover objects, isolates removed pages
src/views/History.tsx   Version history page
src/tools/*             the PDF tools      src/lib/pdfTools.ts   pdf-lib engine
Dockerfile · Dockerfile.static · docker-compose.yml · deploy/nginx.conf · public/_headers
```

## Known limits

* A 500 MB PDF is held in browser memory while you edit it (pdf-lib/pdf.js are in-memory engines); very large files
  need a desktop browser with plenty of RAM.
* Redaction converts a page to an image when it shares content with a redacted page and cannot be proven independent.
  Organize, Split and Merge cannot do that, so in that rare case a kept page keeps the resources it shares with removed pages.
* Password-protected PDFs must be unlocked before upload; ClearPacket encrypts on export but does not decrypt inputs.
* OCR (Tesseract.js) is not bundled; the Text & PHI Scan tool only reads existing text layers.

License: MIT
