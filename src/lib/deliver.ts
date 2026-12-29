import { formatBytes, nowStamp, safeName } from "./format";
import { createTrackedUrl, revoke, trackBlob } from "./blobRegistry";

function toBlob(data: Uint8Array | Blob, mime: string): Blob {
  return data instanceof Blob ? data : new Blob([data as unknown as BlobPart], { type: mime });
}

function click(url: string, filename?: string) {
  const a = document.createElement("a");
  a.href = url;
  if (filename) a.download = filename;
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
}

/** Download with an exact file name (used for versions so the extension is preserved). */
export function deliverAs(filename: string, data: Uint8Array | Blob, mime = "application/pdf"): void {
  const blob = trackBlob(toBlob(data, mime));
  const url = createTrackedUrl(blob);
  click(url, filename.replace(/[\\/:*?"<>|]+/g, "_"));
  // The bytes are already with the browser's download manager — revoke immediately after.
  setTimeout(() => revoke(url), 2000);
}

/** Navigate to a same-origin, single-use download URL (server-side streaming for big files). */
export function deliverFromUrl(url: string, filename: string): void {
  click(url, filename);
}

/**
 * Hand a finished artefact straight to the user's download manager.
 * The object URL is revoked shortly after — nothing stays reachable.
 */
export function deliver(
  name: string,
  data: Uint8Array | Blob,
  mime = "application/pdf",
  tool = "workspace",
): { name: string; size: number; at: number; tool: string } {
  const blob = toBlob(data, mime);
  deliverAs(withExt(name, mime), blob, mime);
  return { name, size: blob.size, at: Date.now(), tool };
}

function withExt(name: string, mime: string): string {
  const base = safeName(name);
  switch (mime) {
    case "application/pdf":
      return `${base}.pdf`;
    case "application/zip":
      return `${base}.zip`;
    case "image/jpeg":
      return `${base}.jpg`;
    case "image/png":
      return `${base}.png`;
    case "text/csv":
      return `${base}.csv`;
    case "text/plain":
      return `${base}.txt`;
    default:
      return base;
  }
}

export function deliverZip(
  name: string,
  entries: { name: string; bytes?: Uint8Array; blob?: Blob }[],
): Promise<number> {
  return (async () => {
    const JSZip = (await import("jszip")).default;
    const zip = new JSZip();
    const used = new Set<string>();
    for (const e of entries) {
      const ext = /\.[a-z0-9]{2,4}$/i.exec(e.name)?.[0] ?? "";
      const stem = safeName(e.name);
      let candidate = `${stem}${ext}`;
      let i = 1;
      while (used.has(candidate)) candidate = `${stem}-${++i}${ext}`;
      used.add(candidate);
      if (e.bytes) zip.file(candidate, e.bytes);
      else if (e.blob) zip.file(candidate, e.blob);
    }
    const out = await zip.generateAsync({ type: "blob", compression: "DEFLATE", compressionOptions: { level: 6 } });
    deliver(name, out, "application/zip");
    return out.size;
  })();
}

export function stampedName(original: string, suffix: string): string {
  return `${safeName(original)}.${suffix}.${nowStamp()}`;
}

export function sizeLabel(n: number): string {
  return formatBytes(n);
}
