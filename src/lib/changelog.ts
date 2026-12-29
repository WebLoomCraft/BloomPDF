export interface Release {
  version: string;
  period: string;
  title: string;
  items: string[];
}

/** Application release notes shown at the bottom of the Version history page. */
export const CHANGELOG: Release[] = [
  {
    version: "1.1.1",
    period: "2026",
    title: "Privacy fixes in redaction, page removal and metadata scrubbing",
    items: [
      "Fixed: a redacted page's original content could remain inside the saved file when another page linked to it, shared a resource dictionary with it, or belonged to the same form. Files redacted with 1.1.0 or earlier should be redacted again.",
      "Fixed: the same could happen to pages removed in Organize, Split or Merge.",
      "Fixed: Metadata Scrub un-linked the XMP packet, attachments and scripts but left the data in the file. Leftover objects are now deleted on every save.",
      "Changed: every tool now blanks the document info, XMP and page thumbnails when it saves, not only Metadata Scrub.",
      "Fixed: marks, stamps, page numbers and watermarks landed in the wrong place on rotated or cropped pages; the watermark is now centred.",
      "Fixed: check marks are drawn as strokes, and characters the built-in fonts cannot draw no longer abort a save.",
      "Fixed: rotating a page that was already rotated had no effect; merged files no longer store shared fonts and images once per page.",
    ],
  },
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
