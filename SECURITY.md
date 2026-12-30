# ClearPacket — Security Policy & Threat Model

**Version:** 1.0 · **Status:** Active · **Contact:** `security@clearpacket.example` (PGP key in `docs/security-key.txt`)

---

## 1. Reporting a vulnerability

Do **not** open a public GitHub issue for anything you believe could expose PHI.

1. Email `security@clearpacket.example` with reproduction steps, build hash and browser/OS.
2. You will receive an acknowledgement within **3 business days**.
3. Triage verdict within **14 days**; patch or mitigation for High/Critical within **30 days**.

Please test only against your own documents on your own machine. In local mode ClearPacket
performs zero network egress, so there is no test account or sandbox tenant. The optional
temporary-workspace server (§3a) is self-hosted — test it on your own instance, never on someone
else's deployment.

---

## 2. Supported versions

| Version | Status     | Note                              |
| ------- | ---------- | --------------------------------- |
| 1.x     | ✅ Active  | Security fixes only, no features  |
| < 1.0   | ❌ End of life | Upgrade — CSP and redaction guarantees changed |

---

## 3. Architecture summary

By default ClearPacket is a **static single-page application with no backend** (the optional server is described in §3a). The production build is one
HTML document plus an offline service worker, both served read-only. All PDF parsing, editing,
rasterisation, compression, redaction and encryption happens in JavaScript / WebAssembly inside the
user's browser tab.

```
Browser tab (user device)
├── Main thread         UI, thumbnails, annotation overlay, page layout
├── pdf.js Web Worker   Rasterisation, text extraction, page geometry
├── pdf-lib (in-thread) Merge / split / rotate / reorder / flatten / encrypt / scrub
└── Blob registry       Signed-URL-free object URLs, revoked immediately after download
```

In **local mode** there is no server, API, database, queue, CDN, analytics or crash reporter. In the optional **temporary-workspace mode** a small dependency-free Node process (`server/index.mjs`) additionally stores encrypted uploads for a short time — see §3a.

---

## 3a. Optional temporary-workspace mode (server)

Added in v1.1. The operator can let users upload PDFs to a short-lived workspace on the self-hosted Node server. All editing still happens in the browser; the server only stores bytes and version copies.

| Property | Behaviour |
| --- | --- |
| Capacity | 500 MB per workspace (`CP_MAX_BYTES`), all versions included. Enforced server-side while streaming; over-quota uploads are discarded and answered with HTTP 413. |
| Lifetime | Deleted after 30 minutes of inactivity (`CP_IDLE_MS`), when the user presses *Clear Session & Wipe Memory*, when the tab closes (`pagehide` → `DELETE /api/session`), and on every server boot. A sweeper runs every 15 s. |
| Encryption at rest | AES-256-GCM, per-workspace random key held only in process memory (zeroed on delete). A restart makes leftovers unreadable, and they are deleted at boot. |
| Metadata | File names, version labels and tokens exist only in memory. Disk names are random; nothing is logged. |
| Access | A 256-bit random bearer token (`X-CP-Token`) kept in JS memory — not in cookies, storage or the URL. Downloads use single-use, 60-second ticket URLs. |
| Caching | `Cache-Control: no-store` on every API response; the service worker never caches `/api/*`. |
| Recommended hosting | `docker compose up` — read-only root FS, `/data` mounted as **tmpfs** so even the encrypted bytes never reach a physical disk. |

Residual risks specific to this mode: a compromised server process can read data while a workspace is live (the key is in its memory); the network path must be TLS (terminate it at your reverse proxy); and PHI is now processed by infrastructure you operate, so your HIPAA risk analysis and BAA position for that host must be updated. If that is unacceptable, deploy `Dockerfile.static` — the app then runs in local mode only.

## 4. Threat model

### Assets we protect

1. **Document bytes** (the PDF itself, including embedded images of PHI).
2. **Extracted text** (PHI strings such as SSN, DOB, MRN, payer IDs).
3. **Filenames** — in medical billing these routinely contain patient names, DOS and MRN.
4. **User intent** — which pages a billing agency looked at, and when.

### Trust boundaries

| Boundary                        | Assumption                                                |
| ------------------------------- | --------------------------------------------------------- |
| User device ↔ app               | Trusted. The user owns the data and the device.           |
| App ↔ network                   | **Hostile.** Nothing may leave the tab.                   |
| App ↔ browser storage           | **Hostile.** Nothing may be persisted.                    |
| App ↔ other tabs / extensions   | Hostile. Same-origin isolation is mandatory.              |
| App ↔ downloaded output         | Trusted, but must never silently retain PHI.              |

### Threats & mitigations

| # | Threat                                                        | Mitigation                                                                                       |
| - | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| 1 | Document bytes uploaded to attacker-controlled host           | `connect-src 'self' blob: data:`; runtime egress guard monkey-patches `fetch`, `XMLHttpRequest`, `WebSocket`, `EventSource`, `navigator.sendBeacon` and blocks every non-same-origin attempt. Blocked attempts are surfaced in the Privacy Ledger. |
| 2 | PDF bytes written to `localStorage` / `sessionStorage` / `IndexedDB` / `CacheStorage` | Setters are replaced with throwing shims at boot. Existing storage is enumerated and cleared. `indexedDB.deleteDatabase()` is called for every database. Violations are recorded. |
| 3 | PHI recovered from a redacted file                            | Redaction is **destructive**: affected pages are rasterised at 2× device scale, the redaction boxes are painted onto the raster, and the page is rebuilt as an image-only page in a brand-new PDF object graph. Original text operators, vectors and hidden layers no longer exist in the output. Pages without a box are copied only after they are isolated from the redacted ones (links, shared resource dictionaries, form-field tree); a page that cannot be proven independent is rasterised too. Covered by `tests/engine.test.mjs`. |
| 4 | Metadata leakage (author, XMP history, thumbnails, software)  | Every export writes a fresh `PDFDocument`; the Info dictionary is replaced with an empty one, XMP and page thumbnails are removed, and unreachable objects are deleted from the file on every save (pdf-lib would otherwise write them). Annotations, scripts and embedded files are dropped in scrub mode. |
| 5 | Stale blob URLs keeping PHI alive in RAM                      | `URL.revokeObjectURL()` is called immediately after the download is triggered and again on wipe. |
| 6 | Session forgotten — operator walks away                       | Configurable inactivity auto-purge (default **15 minutes**), with a visible countdown.           |
| 7 | `beforeunload` data loss                                      | Confirmation prompt when documents are resident.                                                 |
| 8 | Main-thread freeze leaks timing of large claim packets        | Rasterisation and text extraction run in a dedicated pdf.js worker.                              |
| 9 | Supply-chain / runtime CDN swap                               | Every dependency is bundled at build time. `deploy/nginx.conf` and `public/_headers` forbid external origins; the Docker build fails if the artifact references an absolute external URL. |
| 10 | Clickjacking / framing                                       | `frame-ancestors 'none'` + `X-Frame-Options: DENY`.                                              |
| 11 | MIME sniffing                                                | `X-Content-Type-Options: nosniff`, `object-src 'none'`.                                          |
| 12 | Weak crypto in PDF security handler                          | Only AES-256 / AES-128 are exposed in the UI; RC4 requires an explicit opt-in flag and is disabled by default. |

### Out of scope (explicitly not defended against)

- Compromised browsers, malicious extensions, or hostile operating systems.
- Screen capture, photography of the monitor, or shoulder surfing.
- A user choosing to email a file that still contains PHI — ClearPacket cannot follow data.
- Forensic recovery from swap/pagefile. Browsers do not offer `mlock`; this is a platform limit.
- Malformed-PDF DoS. Parsing untrusted PDFs in a worker limits blast radius but does not eliminate it.

---

## 5. HIPAA responsibility statement

> **No web application is "HIPAA certified."** HIPAA certifies no software product; it regulates
> covered entities and business associates.

ClearPacket's architecture **eliminates server-side PHI storage** because there is no server and no
storage. That reduces the technical burden on a billing agency, but the agency remains fully
responsible for the administrative, physical and technical safeguards in 45 CFR §164. Subpart C,
specifically:

1. **§164.312(a)(1) Access control** — deploy on an authenticated intranet host; do not expose the
   container to the public internet.
2. **§164.312(a)(2)(iv) Encryption at rest and in transit** — serve over TLS. PHI exists only in
   device RAM and in the files the operator chooses to save; protect the workstation and the
   destination drive.
3. **§164.312(b) Audit controls** — ClearPacket keeps no audit log by design (it cannot log what it
   never stores). Pair it with your existing workstation/DLP audit tooling.
4. **§164.312(c) Integrity** — always re-open and visually verify redacted output before submission.
5. **§164.312(e)(1) Transmission security** — the download folder, MFTP portal and payer submission
   channels are **outside** ClearPacket's boundary.
6. **Workforce training** — operators must understand that closing the tab is the wipe action, and
   that downloaded files must be deleted after submission.

Signed **Business Associate Agreements are not required** for ClearPacket itself, because the vendor
never receives, transmits, stores or can access PHI. A BAA **is** required for your hosting provider
if you self-host on shared infrastructure that could observe request logs.

---

## 6. Verification & acceptance criteria

Server-side guarantees (quota, encryption at rest, idle deletion, wipe, single-use tickets) are covered by the dependency-free suite in `tests/server.test.mjs` — run `npm test`. The browser-level checks below are written as acceptance criteria for a Playwright/Cypress suite and as manual audit steps; they are not yet automated in this repository.

| # | Test                    | Assertion                                                                                                    |
| - | ----------------------- | ------------------------------------------------------------------------------------------------------------ |
| 1 | **Zero network leak**   | Load the app, upload, edit, merge, compress, redact, download. Assert **0** outbound HTTP/WebSocket requests after initial page load, and that `window.__clearpacket.privacy.blocked === 0`. |
| 2 | **Zero storage persistence** | After the same flow, `localStorage.length === 0`, `sessionStorage.length === 0`, `indexedDB.databases() === []`, `caches.keys()` only contains the static shell (no document bytes, no filenames). |
| 3 | **Permanent redaction** | Run `pdftotext` (poppler) over the redacted output and grep for the source strings. Assert the strings are absent **and** that the affected page's content stream contains no text operators at all. |
| 4 | **Memory wipe**         | Trigger *Clear Session & Wipe Memory*, then assert no `Blob`/`ArrayBuffer` handles remain reachable, `performance.memory.usedJSHeapSize` returns to baseline, and the workspace is empty. |
| 5 | **Offline capability**  | Build, serve statically, disable network in the browser context, repeat the whole flow. Assert success.        |

Manual audit commands:

```bash
# 3. Confirm no text survives redaction
pdftotext -layout redacted-output.pdf - | grep -iF "patient-name-here" || echo "PASS: no text leaked"

# 2. Confirm no bytes were persisted
node -e "console.log(localStorage.length, sessionStorage.length)"
```

---

## 7. Build & distribution integrity

- Reproducible static build: `npm ci && npm run build` → `dist/`.
- Container: `docker build -t clearpacket .` → `node:22-alpine`, non-root `node` user, read-only root FS, `/data` on tmpfs (see `docker-compose.yml`). A static-only nginx image is available via `Dockerfile.static`.
- Digest pinning is expected in a regulated deployment: replace `node:22-alpine` / `1.27-alpine` with the digests approved by your image scanner.
- Every release artifact should be published alongside its SHA-256 manifest so an intranet operator can verify the bundle they are about to serve.

---

## 8. Known limitations (disclosed)

- Browsers cannot pin JS heap memory; wipe clears every reachable reference and schedules a GC hint,
  but it is not a cryptographic erasure guarantee against swap.
- PDF password **removal** (decrypting an already-encrypted document) requires the correct password
  and a full re-write; ClearPacket supports AES-256 encryption on export and will tell you plainly
  when an input document cannot be parsed because it is encrypted.
- OCR for scanned faxes requires locally provisioned Tesseract assets (see `README.md` → *Offline
  OCR provisioning*). Nothing is downloaded at runtime, so if the assets are absent the module
  reports itself as *not provisioned* rather than reaching for a CDN.
