# Security

## What the server stores

- Uploaded PDFs and every saved version, for at most 30 minutes after the last activity on that PDF.
- Files are encrypted on disk with AES-256-GCM, one key per version. Keys, file names and history exist only in the
  server process's memory. A restart or crash makes leftover files unreadable, and they are removed at the next start.
- Logs contain times, sizes and the first characters of random ids. No file names and no content.

## Who can reach a file

- A random 256-bit session cookie (HttpOnly, SameSite=Strict) set at the first upload. There are no user accounts:
  anyone who can reach the site can upload, and anyone using the same browser profile can open its files.
- Put the site behind your VPN or login. That is not optional for patient information.

## What the app does in the browser

- Editing, redaction, OCR and compression run in the browser. Nothing is loaded from other sites, enforced by a
  Content Security Policy sent by the server.
- Nothing is written to localStorage, sessionStorage, IndexedDB or Cache Storage.
- Redacted pages are rebuilt as images and the other pages are detached from them. The result is read back and is not
  saved if text remains on a redacted page.
- Every save removes the document information, XMP metadata, attachments, scripts, thumbnails and hidden comments.

## What it does not protect against

- Someone with control of the running server can read files while they are held.
- Deleted files are removed from the file system, not overwritten. Encryption with discarded keys is the safeguard.
- Earlier versions still contain redacted text until they are deleted. The app offers to delete them.
- Redaction removes what is marked. It does not look for the same information elsewhere.
- Browsers may keep large files in their own temporary disk space. Use disk encryption on workstations.
- Photo details (EXIF) inside images already embedded in an uploaded PDF are not removed.

## HIPAA

No web application is "HIPAA certified". With server storage on, the server handles protected health information.
The operator is responsible for HTTPS, access control, audit requirements, a business associate agreement with any
hosting provider, and workstation safeguards: disk encryption, screen locks, trusted browser extensions, and deleting
downloaded files after submission. An earlier design kept all files in the browser. To have that behaviour, publish
only the `dist` folder and do not run the server.
