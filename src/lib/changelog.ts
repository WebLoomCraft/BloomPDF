export interface Release {
  version: string;
  period: string;
  title: string;
  items: string[];
}

/** Application release notes shown at the bottom of the Version history page. */
export const CHANGELOG: Release[] = [
  {
    version: "1.2.0",
    period: "2026",
    title: "ClearPacket is now Bloom PDF",
    items: [
      "Renamed the app to Bloom PDF across the interface, install manifest, container images and documentation. Your documents, settings and deployment variables (CP_*) are unaffected.",
      "Every tool now shares one source picker and one progress panel, so they look and behave the same everywhere.",
      "The privacy ledger now counts the download blobs held in memory, replacing a buffer counter that always read 0.",
      "Removed unused code paths and duplicated helpers.",
    ],
  },
  {
    version: "1.1.2",
    period: "2026",
    title: "Redaction accuracy, editor fixes and finished tool pages",
    items: [
      "Fixed: “Auto-detect PHI” and “Find & redact” boxed the wrong place on cropped or rotated pages; boxes now follow the text exactly, including rotated and vertical text.",
      "Fixed: words split across several text runs on one line could escape the PHI scan; phone numbers in brackets now include the bracket.",
      "Fixed: annotations could be dragged off the page, text marks did not scale with the zoom level, and a document could be exported with an empty signature box. Delete, Escape and double-click editing now work.",
      "Fixed: highlights default to marker yellow instead of a translucent black box.",
      "Fixed: Merge moved documents unpredictably; Organize gained bulk rotate, delete, keep, reverse and reset; a click now toggles page selection.",
      "Fixed: tool pages kept results, selections or error messages from a previously selected document.",
      "Fixed: rotated thumbnails overflowed their tiles.",
      "Fixed: Stamp page-number preview, disabled button when nothing is enabled, and empty inputs no longer produce invalid sizes.",
      "Fixed: DOCX line breaks, tabs and hex/emoji entities; legacy .doc and .rtf files are rejected with a clear message instead of failing.",
      "Fixed: converted and compressed files are blanked of document info like every other save; the PDF version in Metadata is read correctly.",
      "Fixed: same-origin beacons and WebSockets were wrongly blocked or logged by the network guard.",
      "Server: stored MIME types are restricted so a download can never be served as HTML or script.",
    ],
  },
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
