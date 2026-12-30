export type PhiKind =
  | "SSN"
  | "DOB"
  | "Phone"
  | "Email"
  | "MRN"
  | "Member / Claim ID"
  | "NPI"
  | "Address";

export interface PhiHit {
  kind: PhiKind;
  value: string;
  page: number; // 1-based
  excerpt: string;
}

export const PHI_PATTERNS: { kind: PhiKind; re: RegExp }[] = [
  { kind: "SSN", re: /\b\d{3}[- ]\d{2}[- ]\d{4}\b/g },
  { kind: "DOB", re: /\b(?:0?[1-9]|1[0-2])[/\-.](?:0?[1-9]|[12]\d|3[01])[/\-.](?:19|20)\d{2}\b/g },
  {
    kind: "MRN",
    re: /\b(?:MRN|Medical\s?Record(?:\s?(?:No|#|Number))?)\s*[:#]?\s*[A-Z0-9]{5,12}\b/gi,
  },
  {
    kind: "Member / Claim ID",
    re: /\b(?:Member|Subscriber|Policy|Claim|Case|Auth(?:orization)?)\s*(?:ID|No|#|Number)\s*[:#]?\s*[A-Z0-9-]{5,}\b/gi,
  },
  { kind: "NPI", re: /\bNPI\s*[:#]?\s*\d{10}\b/gi },
  {
    kind: "Phone",
    // No leading \b: it cannot match before "(" or "+", which would drop them from the region.
    re: /(?<![\w+(])(?:\+?1[-. ]?)?(?:\(\d{3}\)\s?|\d{3}[-. ])\d{3}[-. ]\d{4}\b/g,
  },
  {
    kind: "Address",
    re: /\b\d{2,6}\s+[A-Z][a-zA-Z]+\s+(?:St|Street|Ave|Avenue|Rd|Road|Blvd|Boulevard|Dr|Drive|Ln|Lane|Ct|Court|Way|Terrace|Pl|Place)\b\.?/g,
  },
  { kind: "Email", re: /\b[\w.+-]+@[\w-]+\.[A-Za-z]{2,}\b/g },
];

export function scanForPhi(pages: string[], limit = 400): PhiHit[] {
  const hits: PhiHit[] = [];
  for (let p = 0; p < pages.length; p++) {
    const text = pages[p];
    if (!text) continue;
    for (const { kind, re } of PHI_PATTERNS) {
      re.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = re.exec(text)) !== null) {
        const value = m[0].trim();
        if (!value) continue;
        const start = Math.max(0, m.index - 34);
        const end = Math.min(text.length, m.index + value.length + 34);
        hits.push({
          kind,
          value,
          page: p + 1,
          excerpt: `${start > 0 ? "…" : ""}${text.slice(start, end).replace(/\s+/g, " ")}${end < text.length ? "…" : ""}`,
        });
        if (hits.length >= limit) return hits;
      }
    }
  }
  return hits;
}

export const PHI_KIND_SUMMARY: Record<PhiKind, string> = {
  SSN: "Nine-digit taxpayer identifier — always PHI.",
  DOB: "Date of birth — a HIPAA identifier on its own.",
  Phone: "Direct phone number — a HIPAA identifier.",
  Email: "Direct email address — a HIPAA identifier.",
  MRN: "Medical record number — always PHI.",
  "Member / Claim ID": "Payer / claim identifier — PHI when combined with a name.",
  NPI: "National Provider Identifier — usually provider data, not PHI.",
  Address: "Street address — a HIPAA geographic identifier.",
};
