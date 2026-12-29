import { ArrowDownUp, Combine, EyeOff, FileImage, FileMinus2, FileOutput, Hash, Images, LockKeyhole, PenLine, ScanText, Scissors } from 'lucide-react';

export const GROUPS = [
  { name: 'Edit', tools: [
    { id: 'edit', name: 'Edit and sign', about: 'Add text, dates, check marks, highlights and a signature', icon: PenLine },
    { id: 'redact', name: 'Redact', about: 'Remove patient information permanently', icon: EyeOff },
    { id: 'organize', name: 'Organize pages', about: 'Reorder, rotate, duplicate or delete pages', icon: ArrowDownUp },
    { id: 'stamp', name: 'Page numbers and watermark', about: 'Also headers and footers', icon: Hash },
  ] },
  { name: 'Combine and separate', tools: [
    { id: 'merge', name: 'Merge', about: 'Join several PDFs into one packet', icon: Combine },
    { id: 'split', name: 'Split', about: 'Take out pages or cut into parts', icon: Scissors },
    { id: 'from-images', name: 'Pictures to PDF', about: 'Turn scans and photos into a PDF', icon: Images },
    { id: 'to-images', name: 'PDF to pictures', about: 'Save pages as JPG or PNG', icon: FileImage },
  ] },
  { name: 'Get ready to send', tools: [
    { id: 'compress', name: 'Compress', about: 'Fit a portal or email size limit', icon: FileMinus2 },
    { id: 'flatten', name: 'Flatten form', about: 'Make CMS-1500 and UB-04 fields permanent', icon: FileOutput },
    { id: 'lock', name: 'Password copy', about: 'Download a copy that needs a password', icon: LockKeyhole },
    { id: 'text', name: 'Copy text and OCR', about: 'Get text from a PDF or a scan', icon: ScanText },
  ] },
] as const;
export const TOOLS = GROUPS.flatMap(g => [...g.tools]);
export type ToolId = (typeof TOOLS)[number]['id'];
