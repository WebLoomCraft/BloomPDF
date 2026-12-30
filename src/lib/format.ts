export function formatBytes(bytes: number, decimals = 1): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / Math.pow(1024, i);
  return `${value.toFixed(i === 0 ? 0 : decimals)} ${units[i]}`;
}

export function percentDelta(before: number, after: number): string {
  if (before <= 0) return "—";
  const delta = ((after - before) / before) * 100;
  const sign = delta > 0 ? "+" : "";
  return `${sign}${delta.toFixed(1)}%`;
}

export function safeName(name: string): string {
  // Strip anything that could reveal PHI in a shared environment.
  return name.replace(/\.(pdf|jpe?g|png|webp|gif|bmp|docx?|csv|tsv|txt|rtf|zip)$/i, "").replace(/[^\w\-. ]+/g, "_").slice(0, 80) || "document";
}

export function parseRanges(input: string, total: number): number[][] {
  // "1-3, 5, 8-10" → [[0,1,2],[4],[7,8,9]]  (0-indexed groups, order preserved)
  const groups: number[][] = [];
  const clean = input.replace(/\s+/g, "");
  if (!clean) return groups;
  for (const part of clean.split(",")) {
    if (!part) continue;
    const range = part.match(/^(\d+)-(\d+)$/);
    if (range) {
      const start = parseInt(range[1], 10);
      const end = parseInt(range[2], 10);
      if (Number.isNaN(start) || Number.isNaN(end)) continue;
      const lo = Math.max(1, Math.min(start, end));
      const hi = Math.min(total, Math.max(start, end));
      // A range entirely outside the document resolves to nothing instead of the last page.
      if (lo > hi) continue;
      const group: number[] = [];
      for (let i = lo; i <= hi; i++) group.push(i - 1);
      groups.push(group);
      continue;
    }
    const single = parseInt(part, 10);
    if (Number.isNaN(single) || single < 1 || single > total) continue;
    groups.push([single - 1]);
  }
  return groups;
}

export function nowStamp(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
}
