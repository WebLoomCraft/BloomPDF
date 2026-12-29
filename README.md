# RedactPDF

A PDF editor for medical billing teams. Upload a PDF (up to 500 MB), edit it in the browser, and download the
original or the edited version. Every change is kept as a version. Files are deleted after 30 minutes without activity.

## Run it

Needs Node 20 or newer.

    npm ci
    npm run build
    node server/index.mjs

Open http://localhost:8080. Or with Docker:

    docker build -t redactpdf .
    docker run -p 8080:8080 redactpdf

For real use put it behind HTTPS and a login. `deploy/nginx.conf` is a starting point.

`dist/` also works on a plain static host, but then there is no server storage: files stay in the browser tab.
`npm run dev` works the same way, so use the steps above to try server storage.

Run one copy of the server. Files and their keys are not shared between processes.

## Settings (environment variables)

| Name | Default | Meaning |
| --- | --- | --- |
| PORT | 8080 | Port to listen on |
| MAX_FILE_MB | 500 | Largest PDF, uploaded or saved |
| IDLE_MINUTES | 30 | Time without activity before a PDF and its versions are deleted |
| MAX_SESSION_MB | 3000 | Space for one visitor, all files and versions together |
| MAX_TOTAL_MB | 20000 | Space for everyone together. Keep it below the free disk space |
| DATA_DIR | system temp folder | Where the encrypted temporary files go |
| SECURE_COOKIES | off | Set to 1 when the site is only reached over HTTPS |

"Activity" is working on a PDF in the page, saving, viewing or downloading it. An open but unused page does not count.

## Large files

Uploading and downloading are streamed, so the server needs little memory. Editing happens in the browser, which
needs several times the file's size in memory when saving. Files of hundreds of MB need a computer rather than a phone.

## Tests

    node --test tests/server.test.mjs    # size limit, idle deletion, versions, isolation
    node --test tests/engine.test.mjs    # needs poppler-utils and qpdf
    node --test tests/app.test.mjs       # whole app in Chromium; run "npx playwright install chromium" and build first

After upgrading `pdfjs-dist` or `tesseract.js`, run `node scripts/copy-assets.mjs`.

## License

MIT. Bundled parts: pdf-lib (MIT), PDF.js (Apache-2.0), qpdf (Apache-2.0), Tesseract.js (Apache-2.0), Public Sans (OFL-1.1).
