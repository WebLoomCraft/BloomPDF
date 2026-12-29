export interface Release {
  version: string;
  period: string;
  title: string;
  items: string[];
}

/** Application release notes shown at the bottom of the Version history page. */
export const CHANGELOG: Release[] = [
  {
    version: "1.1.0",
    period: "2026",
    title: "Temporary server workspace, downloads & version history",
    items: [
      "Optional server workspace: upload PDFs (500 MB cap per workspace, versions included) and edit them there.",
      "Everything is deleted after 30 minutes of inactivity, on Clear Session, and when the tab closes. Files are AES-256-GCM encrypted at rest with an in-memory key.",
      "Every edit — merge, split, organize, compress, stamp, annotate, redact, flatten, scrub, encrypt, convert — is saved as a new version.",
      "Version history page: download, preview, restore or delete any version; full activity log of every change.",
      "One-click download of the original and the current edited version from the file list on every screen.",
      "Fixed: PDF.js document cache returned a stale document after the first compress/redact run; thumbnails no longer re-parse the file per page.",
      "Fixed: adding a second PDF in Merge did not add its pages; Metadata tool failed on files that contain XMP.",
    ],
  },
  {
    version: "1.0.0",
    period: "2026",
    title: "Initial release — 100% client-side PDF toolkit",
    items: [
      "Merge, split & extract, organize pages, compress presets, convert (PDF ⇄ JPG/PNG, images/DOCX/CSV/TXT → PDF).",
      "Annotate & sign, true permanent redaction, form flattening, metadata scrubbing, AES encryption, PHI text scan.",
      "Zero-egress runtime guard, strict CSP, inactivity auto-purge, instant wipe, offline service worker.",
      "SECURITY.md threat model, nginx Dockerfile for static intranet hosting.",
    ],
  },
];
