import JSZip from "jszip";

/** Extract paragraph text (and heading level) from a .docx, entirely in memory. */
export async function docxToBlocks(bytes: Uint8Array): Promise<{ text: string; heading?: boolean }[]> {
  const zip = await JSZip.loadAsync(bytes);
  const entry = zip.file("word/document.xml");
  if (!entry) throw new Error("This .docx has no word/document.xml part.");
  const xml = await entry.async("string");

  const blocks: { text: string; heading?: boolean }[] = [];
  // `<w:p/>` (an empty paragraph) is self-closing and must not swallow the next paragraph.
  const paragraphRe = /<w:p(?:\s[^>]*?)?(?:\/>|>([\s\S]*?)<\/w:p>)/g;
  let match: RegExpExecArray | null;

  while ((match = paragraphRe.exec(xml)) !== null) {
    const body = match[1] ?? "";
    if (!body) continue;
    const isHeading = /<w:pStyle[^>]*w:val="(?:Heading|Title|T[ií]tulo|berschrift)\s?\d?"/i.test(body);
    const runs: string[] = [];
    const runRe = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:t(?:\s[^>]*)?\/>|<w:(tab|br|cr)\b[^>]*\/>/g;
    let run: RegExpExecArray | null;
    while ((run = runRe.exec(body)) !== null) {
      if (run[2] === "tab") runs.push("\t");
      else if (run[2] === "br" || run[2] === "cr") runs.push("\n");
      else if (run[1] !== undefined) runs.push(decodeXml(run[1]));
    }
    const text = runs.join("").replace(/\s+\n/g, "\n").trim();
    if (!text) continue;
    blocks.push({ text, heading: isHeading });
  }
  if (!blocks.length) throw new Error("No readable paragraphs found in the document.");
  return blocks;
}

export function csvToBlocks(text: string): { text: string; heading?: boolean }[] {
  const rows = text.split(/\r?\n/).filter((r) => r.trim().length);
  if (!rows.length) throw new Error("The CSV contains no rows.");
  const blocks: { text: string; heading?: boolean }[] = [];

  const delimiter = detectDelimiter(rows[0]);
  const parsed = rows.map((r) => splitCsvRow(r, delimiter));
  const cap = (s: string) => (s.length > 38 ? `${s.slice(0, 35)}…` : s);
  // Column widths follow the *capped* cell text (and the widest row, not just the header), so one
  // long free-text cell cannot push every other column off the page.
  const columns = Math.max(...parsed.map((r) => r.length));
  const widths = Array.from({ length: columns }, (_, c) => Math.max(6, ...parsed.map((r) => cap(r[c] ?? "").length)));

  parsed.forEach((row, i) => {
    const line = row.map((cell, c) => cap(cell).padEnd(widths[c], " ")).join("  ");
    blocks.push({ text: line, heading: i === 0 });
    if (i === 0) blocks.push({ text: "".padEnd(widths.reduce((a, b) => a + b + 2, 0), "-") });
  });
  return blocks;
}

function detectDelimiter(row: string): string {
  const counts = [",", ";", "\t", "|"].map((d) => ({ d, n: row.split(d).length }));
  counts.sort((a, b) => b.n - a.n);
  return counts[0].n > 1 ? counts[0].d : ",";
}

function splitCsvRow(row: string, delimiter: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < row.length; i++) {
    const ch = row[i];
    if (ch === '"') {
      if (quoted && row[i + 1] === '"') {
        cur += '"';
        i++;
      } else quoted = !quoted;
    } else if (ch === delimiter && !quoted) {
      out.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

function decodeXml(s: string): string {
  return s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, d) => safeCodePoint(Number(d)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => safeCodePoint(parseInt(h, 16)))
    .replace(/&amp;/g, "&");
}

function safeCodePoint(cp: number): string {
  return Number.isInteger(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : "";
}

export function textToBlocks(text: string): { text: string; heading?: boolean }[] {
  return text
    .split(/\r?\n\s*\r?\n/)
    .map((p) => p.replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .map((p) => ({ text: p }));
}
