import { useEffect, useMemo, useState } from "react";
import { Download, Eraser, FileCheck2, KeyRound, ScanSearch, ShieldCheck, ShieldOff } from "lucide-react";
import { useSession } from "../state/session";
import { TOOL_BY_ID } from "./registry";
import { ActionBar, OptionGroup, ToolLayout } from "../components/ToolLayout";
import { Badge, EmptyState, Notice, Progress, Select, Stat, Switch } from "../components/primitives";
import {
  encryptPdf,
  flattenForms,
  listFormFields,
  readMetadata,
  scrubMetadata,
  type DocMetadata,
  type FormFieldInfo,
  type ScrubOptions,
} from "../lib/pdfTools";
import { publish } from "../lib/publisher";
import { extractPagesText } from "../lib/pdfjs";
import { PHI_KIND_SUMMARY, scanForPhi, type PhiHit } from "../lib/phiScan";
import { formatBytes } from "../lib/format";
import { navigate } from "../components/Files";

function useSource() {
  const { files } = useSession();
  const pdfs = files.filter((f) => f.kind === "pdf");
  const [sourceId, setSourceId] = useState("");
  const source = pdfs.find((f) => f.id === sourceId) ?? pdfs[0];
  useEffect(() => {
    if (!pdfs.some((f) => f.id === sourceId)) setSourceId(source?.id ?? "");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pdfs.map((f) => f.id).join("|")]);
  return { pdfs, source, sourceId, setSourceId };
}

function SourcePicker({ pdfs, source, onChange }: { pdfs: ReturnType<typeof useSource>["pdfs"]; source: ReturnType<typeof useSource>["source"]; onChange: (v: string) => void }) {
  return (
    <Select
      value={source?.id ?? ""}
      onChange={onChange}
      options={pdfs.map((f) => ({ value: f.id, label: `${f.name} · ${f.pageCount}p · ${formatBytes(f.size)}` }))}
    />
  );
}

// ─────────────────────────────────────────────────────────── Flatten ────────

export function FlattenTool() {
  const { setProgress, progress, log } = useSession();
  const { pdfs, source, setSourceId } = useSource();
  const [fields, setFields] = useState<FormFieldInfo[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    setFields(null);
    setError(null);
    if (!source) return;
    setLoading(true);
    listFormFields(source.bytes)
      .then((f) => alive && setFields(f))
      .catch(() => alive && setFields([]))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source?.id, source?.rev]);

  const run = async () => {
    if (!source) return;
    setError(null);
    try {
      setProgress({ pct: 10, message: "Rasterising field appearance streams…" });
      const out = await flattenForms(source.bytes);
      setProgress(null);
      await publish({ tool: "flatten", sourceId: source.id, bytes: out.bytes, label: `Flattened ${out.fields} interactive form field(s)` });
      log(`Flattened ${out.fields} interactive field(s) in ${source.name}. The AcroForm dictionary is gone.`, "ok");
    } catch (err) {
      setProgress(null);
      setError(err instanceof Error ? err.message : "Flatten failed.");
    }
  };

  return (
    <ToolLayout
      tool={TOOL_BY_ID.flatten}
      main={
        <div className="card p-4">
          <h3 className="mb-3 text-sm font-bold text-slate-700">Interactive form fields</h3>
          {loading ? (
            <p className="text-sm text-slate-500">Reading the AcroForm dictionary…</p>
          ) : fields && fields.length ? (
            <div className="overflow-hidden rounded-xl border border-slate-200">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 text-[10px] tracking-widest text-slate-400 uppercase">
                  <tr>
                    <th className="px-3 py-2">Field name</th>
                    <th className="px-3 py-2">Type</th>
                    <th className="px-3 py-2">Value</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {fields.map((f, i) => (
                    <tr key={`${f.name}-${i}`}>
                      <td className="px-3 py-2 font-mono text-[11px] text-slate-700">{f.name}</td>
                      <td className="px-3 py-2">
                        <Badge tone="slate">{f.type}</Badge>
                      </td>
                      <td className="max-w-[220px] truncate px-3 py-2 text-slate-600">{f.value || "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <EmptyState icon={<FileCheck2 className="h-6 w-6" />} title="No interactive fields">
              This document has no AcroForm fields. It is already static — nothing to flatten.
            </EmptyState>
          )}
          {error ? <div className="mt-3"><Notice tone="error">{error}</Notice></div> : null}
        </div>
      }
      aside={
        <div className="space-y-3">
          {progress ? (
            <div className="card p-4">
              <Progress pct={progress.pct} message={progress.message} />
            </div>
          ) : null}
          <OptionGroup title="Source">
            <SourcePicker pdfs={pdfs} source={source} onChange={setSourceId} />
          </OptionGroup>
          <OptionGroup title="Why flatten?" desc="CMS-1500, UB-04 and patient authorisation forms arrive as fillable PDFs. Filled values stored as field objects can be edited or extracted again downstream — flattening paints them permanently into the page content.">
            <Switch checked locked label="Burn appearance streams" hint="Field widgets and their /Annots entries are removed from the page." />
            <Switch checked locked label="Keep visual fidelity" hint="Values are drawn exactly as the field rendered them." />
          </OptionGroup>
          <ActionBar note="Flattening is performed with pdf-lib inside this tab. No field values are transmitted anywhere.">
            <button className="btn-primary flex-1" disabled={!source || !fields?.length} onClick={() => void run()}>
              <Download className="h-4 w-4" /> Flatten & download
            </button>
          </ActionBar>
        </div>
      }
    />
  );
}

// ─────────────────────────────────────────────────────────── Metadata ───────

const DEFAULT_SCRUB: ScrubOptions = {
  annotations: true,
  javascript: true,
  embeddedFiles: true,
  thumbnails: true,
};

export function MetadataTool() {
  const { setProgress, progress, log } = useSession();
  const { pdfs, source, setSourceId } = useSource();
  const [meta, setMeta] = useState<DocMetadata | null>(null);
  const [opts, setOpts] = useState<ScrubOptions>(DEFAULT_SCRUB);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  useEffect(() => setDone(null), [source?.id]);

  useEffect(() => {
    let alive = true;
    setMeta(null);
    setError(null);
    if (!source) return;
    readMetadata(source.bytes)
      .then((m) => alive && setMeta(m))
      .catch((e) => alive && setError(e instanceof Error ? e.message : "Could not read metadata"));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source?.id, source?.rev]);

  const rows: [string, string][] = meta
    ? [
        ["Title", meta.title || "—"],
        ["Author", meta.author || "—"],
        ["Subject", meta.subject || "—"],
        ["Keywords", meta.keywords || "—"],
        ["Creator", meta.creator || "—"],
        ["Producer", meta.producer || "—"],
        ["Created", meta.creationDate],
        ["Modified", meta.modDate],
        ["Pages", String(meta.pageCount)],
        ["AcroForm fields", `${meta.fieldCount}`],
        ["Annotations", String(meta.annotationCount)],
        ["XMP packet", meta.hasXmp ? "present" : "none"],
        ["Encrypted", meta.isEncrypted ? "yes" : "no"],
      ]
    : [];

  const leaking = meta
    ? Boolean(
        meta.title ||
          meta.author ||
          meta.subject ||
          meta.keywords ||
          meta.creator ||
          meta.producer ||
          meta.hasXmp ||
          meta.annotationCount,
      )
    : false;

  const run = async () => {
    if (!source) return;
    setError(null);
    try {
      setProgress({ pct: 8, message: "Rewriting document dictionary…" });
      const bytes = await scrubMetadata(source.bytes, opts);
      setProgress(null);
      await publish({ tool: "metadata", sourceId: source.id, bytes, label: `Scrubbed metadata (Info dictionary, XMP${opts.annotations ? ", annotations" : ""})` });
      setDone(`Clean copy is ${formatBytes(bytes.byteLength)} (source ${formatBytes(source.size)}).`);
      log(`Metadata scrubbed from ${source.name}: Info dictionary zeroed, XMP removed, ${opts.annotations ? "annotations dropped" : "annotations kept"}.`, "ok");
    } catch (err) {
      setProgress(null);
      setError(err instanceof Error ? err.message : "Scrub failed.");
    }
  };

  return (
    <ToolLayout
      tool={TOOL_BY_ID.metadata}
      main={
        <div className="space-y-4">
          <div className="card p-4">
            <div className="mb-3 flex items-center justify-between gap-2">
              <h3 className="text-sm font-bold text-slate-700">Document dictionary</h3>
              {meta ? (
                <Badge tone={leaking ? "amber" : "green"}>
                  {leaking ? "Potentially identifying" : "Already clean"}
                </Badge>
              ) : null}
            </div>
            {meta ? (
              <div className="overflow-hidden rounded-xl border border-slate-200">
                <table className="w-full text-left text-xs">
                  <tbody className="divide-y divide-slate-100">
                    {rows.map(([k, v]) => (
                      <tr key={k}>
                        <th className="w-44 bg-slate-50 px-3 py-2 text-[10px] font-bold tracking-widest text-slate-400 uppercase">
                          {k}
                        </th>
                        <td className="px-3 py-2 font-mono text-[11px] break-all text-slate-700">{v}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <EmptyState icon={<ShieldCheck className="h-6 w-6" />} title="No document selected">
                Load a PDF to inspect what it quietly says about you and your patient.
              </EmptyState>
            )}
          </div>
          {error ? <Notice tone="error">{error}</Notice> : null}
          {done ? <Notice tone="ok" title="Scrubbed">{done}</Notice> : null}
        </div>
      }
      aside={
        <div className="space-y-3">
          {progress ? (
            <div className="card p-4">
              <Progress pct={progress.pct} message={progress.message} />
            </div>
          ) : null}
          <OptionGroup title="Source">
            <SourcePicker pdfs={pdfs} source={source} onChange={setSourceId} />
          </OptionGroup>
          <OptionGroup title="Strip on export" desc="Every export from ClearPacket already writes a fresh document; these switches control how aggressively the source objects are removed too.">
            <Switch checked={opts.annotations} onChange={(v) => setOpts({ ...opts, annotations: v })} label="Remove annotations" hint="Comments, highlights, redlines and their hidden text payloads." />
            <Switch checked={opts.javascript} onChange={(v) => setOpts({ ...opts, javascript: v })} label="Remove name tree / JS" hint="Document-level JavaScript actions and named destinations." />
            <Switch checked={opts.embeddedFiles} onChange={(v) => setOpts({ ...opts, embeddedFiles: v })} label="Remove embedded files" hint="Attachments tucked inside the PDF container." />
            <Switch checked locked label="Remove page thumbnails, XMP and document info" hint="Always removed, on every save from every tool." />
          </OptionGroup>
          <ActionBar note="Author names and editing history are exactly the kind of incidental disclosure HIPAA treats as a breach trigger.">
            <button className="btn-primary flex-1" disabled={!source} onClick={() => void run()}>
              <ShieldOff className="h-4 w-4" /> Scrub & download
            </button>
          </ActionBar>
        </div>
      }
    />
  );
}

// ─────────────────────────────────────────────────────────── Protect ────────

type PermKey = "printing" | "modifying" | "copying" | "annotating" | "fillingForms" | "contentAccessibility" | "documentAssembly";

export function ProtectTool() {
  const { setProgress, progress, log } = useSession();
  const { pdfs, source, setSourceId } = useSource();
  const [password, setPassword] = useState("");
  const [ownerPassword, setOwnerPassword] = useState("");
  const [algorithm, setAlgorithm] = useState<"AES-256" | "AES-128">("AES-256");
  const [perms, setPerms] = useState<Record<PermKey, boolean>>({
    printing: true,
    modifying: false,
    copying: false,
    annotating: false,
    fillingForms: true,
    contentAccessibility: true,
    documentAssembly: false,
  });
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  useEffect(() => {
    setDone(null);
    setError(null);
  }, [source?.id]);

  const strength = useMemo(() => {
    let s = 0;
    if (password.length >= 8) s++;
    if (password.length >= 14) s++;
    if (/[a-z]/.test(password) && /[A-Z]/.test(password)) s++;
    if (/\d/.test(password)) s++;
    if (/[^\w]/.test(password)) s++;
    return s;
  }, [password]);

  const run = async () => {
    if (!source) return;
    setError(null);
    setDone(null);
    if (password.length < 4) {
      setError("Choose a password of at least 4 characters. For payer submissions use 12+.");
      return;
    }
    try {
      setProgress({ pct: 12, message: `Applying ${algorithm} security handler…` });
      const bytes = await encryptPdf(source.bytes, {
        userPassword: password,
        ownerPassword: ownerPassword || password,
        algorithm,
        permissions: {
          printing: perms.printing ? "highResolution" : false,
          modifying: perms.modifying,
          copying: perms.copying,
          annotating: perms.annotating,
          fillingForms: perms.fillingForms,
          contentAccessibility: perms.contentAccessibility,
          documentAssembly: perms.documentAssembly,
        },
      });
      setProgress(null);
      await publish({ tool: "protect", mode: "branch", sourceId: source.id, bytes, label: `Encrypted copy (${algorithm}) — password required to open` });
      setDone(`${formatBytes(bytes.byteLength)} · AES encrypted, password required to open.`);
      log(`Encrypted ${source.name} with ${algorithm}. Password was never written to disk or storage.`, "ok");
    } catch (err) {
      setProgress(null);
      setError(err instanceof Error ? err.message : "Encryption failed.");
    }
  };

  const permLabels: Record<PermKey, string> = {
    printing: "Allow printing",
    modifying: "Allow content changes",
    copying: "Allow copy / extract",
    annotating: "Allow comments & marks",
    fillingForms: "Allow filling fields",
    contentAccessibility: "Allow screen readers",
    documentAssembly: "Allow page assembly",
  };

  return (
    <ToolLayout
      tool={TOOL_BY_ID.protect}
      main={
        <div className="space-y-4">
          <div className="card p-4">
            <h3 className="mb-3 text-sm font-bold text-slate-700">Permission matrix</h3>
            <div className="grid gap-2 sm:grid-cols-2">
              {(Object.keys(permLabels) as PermKey[]).map((k) => (
                <button
                  key={k}
                  onClick={() => setPerms((p) => ({ ...p, [k]: !p[k] }))}
                  className={`flex items-center justify-between rounded-lg border px-3 py-2 text-xs transition ${
                    perms[k]
                      ? "border-teal-200 bg-teal-50/60 hover:bg-teal-50"
                      : "border-slate-200 bg-white hover:border-slate-300"
                  }`}
                >
                  <span className="font-semibold text-slate-700">{permLabels[k]}</span>
                  <Badge tone={perms[k] ? "teal" : "slate"}>{perms[k] ? "granted" : "denied"}</Badge>
                </button>
              ))}
            </div>
            <p className="mt-3 text-[11px] leading-snug text-slate-400">
              Permissions are enforced by the PDF security handler when the file is opened with the user
              password. The owner password bypasses them.
            </p>
          </div>
          {error ? <Notice tone="error">{error}</Notice> : null}
          {done ? <Notice tone="ok" title="Locked">{done}</Notice> : null}
        </div>
      }
      aside={
        <div className="space-y-3">
          {progress ? (
            <div className="card p-4">
              <Progress pct={progress.pct} message={progress.message} />
            </div>
          ) : null}
          <OptionGroup title="Source">
            <SourcePicker pdfs={pdfs} source={source} onChange={setSourceId} />
          </OptionGroup>
          <OptionGroup title="Passwords">
            <label className="block">
              <span className="field-label">User password (opens the file)</span>
              <input
                className="input"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••••"
              />
            </label>
            <label className="block">
              <span className="field-label">Owner password (changes permissions)</span>
              <input
                className="input"
                type="password"
                value={ownerPassword}
                onChange={(e) => setOwnerPassword(e.target.value)}
                placeholder="optional — defaults to user password"
              />
            </label>
            <div className="flex items-center gap-2">
              <span className="field-label mb-0">Strength</span>
              <div className="flex gap-1">
                {[0, 1, 2, 3, 4].map((i) => (
                  <span
                    key={i}
                    className={`h-1.5 w-6 rounded-full ${
                      i < strength ? (strength >= 3 ? "bg-emerald-500" : "bg-amber-500") : "bg-slate-200"
                    }`}
                  />
                ))}
              </div>
            </div>
          </OptionGroup>
          <OptionGroup title="Cipher">
            <Select
              value={algorithm}
              onChange={(v) => setAlgorithm(v as "AES-256" | "AES-128")}
              options={[
                { value: "AES-256", label: "AES-256 (ISO 32000-2 recommended)" },
                { value: "AES-128", label: "AES-128 (legacy reader support)" },
              ]}
            />
            <Notice tone="info">
              RC4 is not offered. It is cryptographically broken and only exists for compatibility with
              viewers from before 2005.
            </Notice>
          </OptionGroup>
          <ActionBar note="The password lives in this tab's memory only. Nothing is hashed, logged or stored.">
            <button className="btn-primary flex-1" disabled={!source} onClick={() => void run()}>
              <KeyRound className="h-4 w-4" /> Encrypt & download
            </button>
          </ActionBar>
        </div>
      }
    />
  );
}

// ─────────────────────────────────────────────────────────── Search ─────────

export function SearchTool() {
  const { setProgress, progress, log } = useSession();
  const { pdfs, source, setSourceId } = useSource();
  const [pages, setPages] = useState<string[] | null>(null);
  const [hits, setHits] = useState<PhiHit[]>([]);
  const [query, setQuery] = useState("");
  const [matches, setMatches] = useState<{ page: number; line: string }[]>([]);
  const [searched, setSearched] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Results describe one specific set of bytes — never show them next to a different document.
  useEffect(() => {
    setPages(null);
    setHits([]);
    setMatches([]);
    setSearched(false);
    setError(null);
  }, [source?.id, source?.rev]);

  const load = async () => {
    if (!source) return;
    setError(null);
    try {
      setProgress({ pct: 3, message: "Extracting the text layer…" });
      const text = await extractPagesText(source.bytes, (p, total) =>
        setProgress({ pct: (p / total) * 100, message: `Page ${p} of ${total}` }),
      );
      setProgress(null);
      setPages(text);
      const found = scanForPhi(text);
      setHits(found);
      log(
        `Extracted ${text.reduce((n, t) => n + t.length, 0).toLocaleString()} characters from ${text.length} pages. ${found.length} potential PHI identifier(s) flagged.`,
        found.length ? "warn" : "ok",
      );
    } catch (err) {
      setProgress(null);
      setError(err instanceof Error ? err.message : "Extraction failed.");
    }
  };

  const summary = useMemo(() => {
    const byKind = new Map<string, number>();
    for (const h of hits) byKind.set(h.kind, (byKind.get(h.kind) ?? 0) + 1);
    return Array.from(byKind.entries()).sort((a, b) => b[1] - a[1]);
  }, [hits]);

  const doSearch = () => {
    setSearched(Boolean(pages && query.trim()));
    if (!pages || !query.trim()) return setMatches([]);
    const q = query.toLowerCase();
    const out: { page: number; line: string }[] = [];
    pages.forEach((text, i) => {
      text.split("\n").forEach((line) => {
        if (line.toLowerCase().includes(q)) out.push({ page: i + 1, line: line.trim().slice(0, 200) });
      });
    });
    setMatches(out.slice(0, 120));
  };

  return (
    <ToolLayout
      tool={TOOL_BY_ID.search}
      main={
        <div className="space-y-4">
          <div className="card p-4">
            <div className="mb-3 flex items-center justify-between gap-2">
              <h3 className="text-sm font-bold text-slate-700">Offline PHI scan</h3>
              {hits.length ? <Badge tone="rose">{hits.length} flag(s)</Badge> : pages ? <Badge tone="green">Clean</Badge> : null}
            </div>
            {!pages ? (
              <EmptyState icon={<ScanSearch className="h-6 w-6" />} title="Nothing scanned yet">
                ClearPacket reads the text layer with pdf.js in a Web Worker and sweeps it locally for HIPAA
                identifiers. No text ever leaves this tab.
              </EmptyState>
            ) : (
              <>
                <div className="mb-3 grid gap-2 sm:grid-cols-4">
                  <Stat label="Pages" value={pages.length} />
                  <Stat label="Characters" value={pages.reduce((n, t) => n + t.length, 0).toLocaleString()} />
                  <Stat
                    label="PHI flags"
                    value={hits.length}
                    tone={hits.length ? "rose" : "teal"}
                  />
                  <Stat label="Identifier types" value={summary.length} />
                </div>

                {summary.length ? (
                  <div className="space-y-2">
                    {summary.map(([kind, count]) => (
                      <div key={kind} className="rounded-lg border border-slate-200 px-3 py-2">
                        <div className="flex items-center justify-between">
                          <span className="text-xs font-bold text-slate-700">{kind}</span>
                          <span className="text-[11px] font-bold tabular-nums text-rose-600">{count}</span>
                        </div>
                        <p className="mt-0.5 text-[11px] text-slate-400">
                          {PHI_KIND_SUMMARY[kind as keyof typeof PHI_KIND_SUMMARY]}
                        </p>
                        <ul className="mt-1.5 space-y-1">
                          {hits
                            .filter((h) => h.kind === kind)
                            .slice(0, 6)
                            .map((h, i) => (
                              <li key={i} className="rounded bg-slate-50 px-2 py-1 font-mono text-[10px] text-slate-600">
                                <span className="font-bold text-rose-600">p{h.page}</span> {h.excerpt}
                              </li>
                            ))}
                          {hits.filter((h) => h.kind === kind).length > 6 ? (
                            <li className="px-2 text-[10px] text-slate-400">
                              +{hits.filter((h) => h.kind === kind).length - 6} more
                            </li>
                          ) : null}
                        </ul>
                      </div>
                    ))}
                  </div>
                ) : (
                  <Notice tone="ok" title="No structured identifiers found">
                    The regex sweep found nothing. It cannot detect names or free-text PHI — always review
                    visually, or{" "}
                    <button className="font-bold underline" onClick={() => navigate("redact")}>
                      jump to the Redaction tool
                    </button>{" "}
                    and mark them by hand.
                  </Notice>
                )}
              </>
            )}
          </div>

          {searched && !matches.length ? (
            <Notice tone="info" title="No matches">
              The search text does not occur in the extracted text layer.
            </Notice>
          ) : null}

          {matches.length ? (
            <div className="card p-4">
              <h3 className="mb-2 text-sm font-bold text-slate-700">
                Search results · {matches.length}
                {matches.length === 120 ? "+" : ""} line{matches.length === 1 ? "" : "s"}
              </h3>
              <ul className="space-y-1.5">
                {matches.map((m, i) => (
                  <li key={i} className="rounded-lg bg-slate-50 px-3 py-2 text-[11px]">
                    <span className="font-bold text-abyss-700">p{m.page}</span>{" "}
                    <span className="text-slate-600">{m.line}</span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {pages ? (
            <div className="card p-4">
              <h3 className="mb-2 text-sm font-bold text-slate-700">Raw text layer</h3>
              <pre className="max-h-64 overflow-auto rounded-lg bg-abyss-950 p-3 font-mono text-[10px] leading-relaxed text-teal-100 scroll-thin">
                {pages.map((t, i) => `── page ${i + 1} ──\n${t || "(no extractable text — likely a scanned image)"}\n\n`).join("")}
              </pre>
            </div>
          ) : null}
        </div>
      }
      aside={
        <div className="space-y-3">
          {progress ? (
            <div className="card p-4">
              <Progress pct={progress.pct} message={progress.message} />
            </div>
          ) : null}
          {error ? <Notice tone="error">{error}</Notice> : null}
          <OptionGroup title="Source">
            <SourcePicker pdfs={pdfs} source={source} onChange={setSourceId} />
            <button className="btn-primary w-full text-xs" onClick={() => void load()} disabled={!source}>
              <ScanSearch className="h-3.5 w-3.5" /> Extract & scan
            </button>
          </OptionGroup>
          {hits.length ? (
            <OptionGroup title="Next step" desc="Flags are only a report — nothing has been removed yet.">
              <button className="btn-danger w-full text-xs" onClick={() => navigate("redact")}>
                <Eraser className="h-3.5 w-3.5" /> Open Permanent Redaction
              </button>
              <p className="text-[11px] leading-snug text-slate-400">
                Then press “Auto-detect PHI in text layer” to box the same identifiers and burn them out.
              </p>
            </OptionGroup>
          ) : null}
          <OptionGroup title="Find text">
            <input
              className="input"
              placeholder="Search the extracted text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && doSearch()}
            />
            <button className="btn-ghost w-full text-xs" onClick={doSearch} disabled={!pages}>
              Search
            </button>
          </OptionGroup>
          <OptionGroup title="Scanned pages?">
            <Notice tone="info" title="Local OCR">
              Pages with no extractable text are scans. ClearPacket can run Tesseract.js <em>only</em> if your
              administrator has placed the traineddata and WASM bundle beside the app bundle — nothing is ever
              fetched from a CDN. Without those local assets this module reports itself as unprovisioned rather
              than reaching out to the internet.
            </Notice>
            <div className="flex items-center gap-2">
              <Badge tone="amber">OCR not provisioned</Badge>
              <span className="text-[11px] text-slate-400">Awaiting local assets</span>
            </div>
          </OptionGroup>
        </div>
      }
    />
  );
}
