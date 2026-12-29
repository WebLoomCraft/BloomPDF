import {
  Eraser,
  FileCheck2,
  Files,
  Gauge,
  LayoutGrid,
  Lock,
  RefreshCcw,
  ScanSearch,
  Scissors,
  ShieldCheck,
  Stamp,
  Wand2,
  type LucideIcon,
} from "lucide-react";

export type ToolId =
  | "merge"
  | "split"
  | "organize"
  | "compress"
  | "convert"
  | "stamp"
  | "annotate"
  | "redact"
  | "flatten"
  | "metadata"
  | "search"
  | "protect";

export interface ToolDef {
  id: ToolId;
  title: string;
  blurb: string;
  icon: LucideIcon;
  group: "core" | "billing" | "secure";
  input: string;
  highlight?: string;
}

export const TOOLS: ToolDef[] = [
  {
    id: "merge",
    title: "Merge PDF",
    blurb: "Drag multiple packets together, reorder files or individual pages, export one combined PDF.",
    icon: Files,
    group: "core",
    input: "PDF · multiple",
    highlight: "Most used",
  },
  {
    id: "split",
    title: "Split & Extract",
    blurb: "Split by page ranges, every N pages, or pull out selected pages into a PDF or ZIP archive.",
    icon: Scissors,
    group: "core",
    input: "PDF",
  },
  {
    id: "organize",
    title: "Organize Pages",
    blurb: "Visual grid to reorder, rotate 90/180/270, duplicate or delete pages before exporting.",
    icon: LayoutGrid,
    group: "core",
    input: "PDF",
  },
  {
    id: "compress",
    title: "Compress PDF",
    blurb: "High Print, Balanced Billing Packet and Compact Portal Upload presets with a before/after readout.",
    icon: Gauge,
    group: "core",
    input: "PDF",
    highlight: "Portal ready",
  },
  {
    id: "convert",
    title: "Convert",
    blurb: "PDF ⇄ JPG/PNG, images → PDF with margin and orientation control, DOCX / CSV / TXT → PDF.",
    icon: RefreshCcw,
    group: "core",
    input: "PDF · JPG · PNG · DOCX · CSV · TXT",
  },
  {
    id: "stamp",
    title: "Stamp & Number",
    blurb: "Page numbers, subtle header/footer text and COPY / CONFIDENTIAL watermarks on every page.",
    icon: Stamp,
    group: "core",
    input: "PDF",
  },
  {
    id: "annotate",
    title: "Annotate & Sign",
    blurb: "Text boxes, checkmarks, date stamps, highlights and freehand signatures burned into the page.",
    icon: Wand2,
    group: "billing",
    input: "PDF",
    highlight: "Billing",
  },
  {
    id: "redact",
    title: "Permanent Redaction",
    blurb: "Rasterise the region and rewrite the content stream so redacted PHI cannot be selected or recovered.",
    icon: Eraser,
    group: "billing",
    input: "PDF",
    highlight: "Critical",
  },
  {
    id: "flatten",
    title: "Flatten Forms",
    blurb: "Turn CMS-1500, UB-04 and patient-authorisation fields into static page content on one click.",
    icon: FileCheck2,
    group: "billing",
    input: "PDF",
  },
  {
    id: "search",
    title: "Text & PHI Scan",
    blurb: "Extract the text layer offline and sweep it for SSNs, DOBs, MRNs, claim IDs and addresses.",
    icon: ScanSearch,
    group: "billing",
    input: "PDF",
  },
  {
    id: "metadata",
    title: "Metadata Scrub",
    blurb: "Strip XMP, author names, edit history, thumbnails, hidden annotations and embedded files.",
    icon: ShieldCheck,
    group: "secure",
    input: "PDF",
  },
  {
    id: "protect",
    title: "Encrypt & Permissions",
    blurb: "AES-256 password lock with printing, copying and assembly permission controls — all in browser.",
    icon: Lock,
    group: "secure",
    input: "PDF",
  },
];

export const TOOL_BY_ID = Object.fromEntries(TOOLS.map((t) => [t.id, t])) as Record<ToolId, ToolDef>;

export const GROUP_LABEL: Record<ToolDef["group"], string> = {
  core: "Core PDF utilities",
  billing: "Billing & privacy tools",
  secure: "Security & session hygiene",
};
