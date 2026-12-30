import { ArrowLeft, Building2, Cpu, Lock, MemoryStick, ShieldCheck, Trash2 } from "lucide-react";
import type { ToolId } from "../tools/registry";
import { GROUP_LABEL, TOOLS, TOOL_BY_ID, type ToolDef } from "../tools/registry";
import { Dropzone, Footer } from "../components/Shell";
import { Badge, Notice } from "../components/primitives";
import { MergeTool, OrganizeTool, SplitTool } from "../tools/PageTools";
import { CompressTool, ConvertTool } from "../tools/FileTools";
import { AnnotateTool, RedactTool } from "../tools/EditTools";
import { StampTool } from "../tools/StampTool";
import { FlattenTool, MetadataTool, ProtectTool, SearchTool } from "../tools/SecureTools";
import { formatBytes } from "../lib/format";
import { useSession } from "../state/session";

const TOOL_COMPONENTS: Record<ToolId, () => React.JSX.Element> = {
  merge: MergeTool,
  split: SplitTool,
  organize: OrganizeTool,
  compress: CompressTool,
  convert: ConvertTool,
  stamp: StampTool,
  annotate: AnnotateTool,
  redact: RedactTool,
  flatten: FlattenTool,
  metadata: MetadataTool,
  search: SearchTool,
  protect: ProtectTool,
};

export function Home({ onOpenTool }: { onOpenTool: (id: ToolId) => void }) {
  const { files, residentBytes, entries, dirty, mode } = useSession();
  const groups: ToolDef["group"][] = ["core", "billing", "secure"];

  return (
    <>
      <section className="relative overflow-hidden border-b border-slate-200 bg-gradient-to-b from-white via-abyss-50/70 to-paper">
        <div
          aria-hidden
          className="pointer-events-none absolute -top-24 -right-24 h-72 w-72 rounded-full bg-teal-200/30 blur-3xl"
        />
        <div className="mx-auto max-w-[1500px] px-4 pt-10 pb-8 lg:px-6">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone="teal">Open source · MIT</Badge>
            <Badge tone="slate">Static build · self-hostable</Badge>
            <Badge tone="green">Version history</Badge>
          </div>
          <h1 className="mt-4 max-w-3xl text-3xl leading-tight font-extrabold tracking-tight text-abyss-950 sm:text-4xl lg:text-[2.75rem]">
            Edit PDFs privately — in your browser, or in a 30-minute temporary workspace.
          </h1>
          <p className="mt-3 max-w-2xl text-[15px] leading-relaxed text-slate-600">
            Built for medical billing agencies handling Protected Health Information. Merge, split, organise,
            compress, redact and flatten CMS-1500 and UB-04 packets. Work entirely in browser RAM, or switch on the temporary server workspace: up to 500 MB, encrypted at rest, deleted after 30 minutes of inactivity — and every edit is saved as a version you can download or restore.
          </p>

          <div className="mt-6 grid max-w-5xl gap-2 sm:grid-cols-2 lg:grid-cols-4">
            {[
              {
                icon: Lock,
                label: mode === "server" ? "Temp server copy" : "0 uploads",
                sub: mode === "server" ? "500 MB cap · deleted after 30 min idle" : "connect-src 'self' enforced at runtime",
              },
              { icon: MemoryStick, label: `${formatBytes(residentBytes)} resident`, sub: "released on wipe" },
              { icon: Trash2, label: "Auto-purge", sub: "idle timer + beforeunload guard" },
              { icon: Cpu, label: "Web Workers", sub: "pdf.js parsing off the UI thread" },
            ].map((s) => {
              const Icon = s.icon;
              return (
                <div key={s.label} className="card flex items-center gap-3 px-3 py-2.5">
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-abyss-50 text-abyss-700">
                    <Icon className="h-4 w-4" />
                  </span>
                  <span className="min-w-0">
                    <span className="block truncate text-[13px] font-bold text-abyss-900">{s.label}</span>
                    <span className="block truncate text-[11px] text-slate-500">{s.sub}</span>
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      <main className="mx-auto max-w-[1500px] space-y-8 px-4 py-8 lg:px-6">
        <Dropzone />

        {dirty ? (
          <div className="card flex flex-wrap items-center justify-between gap-3 px-4 py-3">
            <div>
              <div className="text-sm font-bold text-abyss-900">
                {files.length} document{files.length === 1 ? "" : "s"} resident in this tab
              </div>
              <p className="text-[12px] text-slate-500">
                Pick a tool below. Everything runs locally; use the red button above to purge instantly.
              </p>
            </div>
            {entries.length ? (
              <p className="max-w-md truncate text-[11px] text-slate-400">Last action: {entries[0].message}</p>
            ) : null}
          </div>
        ) : null}

        {groups.map((g) => (
          <section key={g}>
            <div className="mb-3 flex items-center gap-2">
              <h2 className="text-xs font-bold tracking-widest text-slate-400 uppercase">{GROUP_LABEL[g]}</h2>
              <span className="h-px flex-1 bg-slate-200" />
            </div>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
              {TOOLS.filter((t) => t.group === g).map((tool) => {
                const Icon = tool.icon;
                return (
                  <button
                    key={tool.id}
                    onClick={() => onOpenTool(tool.id)}
                    className="card group relative flex h-full flex-col p-4 text-left transition-all duration-150 hover:-translate-y-0.5 hover:border-abyss-300 hover:shadow-lg"
                  >
                    {tool.highlight ? (
                      <span className="absolute top-3 right-3">
                        <Badge tone={tool.id === "redact" ? "rose" : "teal"}>{tool.highlight}</Badge>
                      </span>
                    ) : null}
                    <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-abyss-50 text-abyss-700 transition group-hover:bg-abyss-800 group-hover:text-teal-100">
                      <Icon className="h-5 w-5" />
                    </span>
                    <span className="mt-3 text-[15px] font-bold text-abyss-900">{tool.title}</span>
                    <span className="mt-1 flex-1 text-[12px] leading-relaxed text-slate-500">{tool.blurb}</span>
                    <span className="mt-3 text-[10px] font-bold tracking-widest text-slate-400 uppercase">
                      {tool.input}
                    </span>
                  </button>
                );
              })}
            </div>
          </section>
        ))}

        <section className="grid gap-3 lg:grid-cols-3">
          <div className="card p-4">
            <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-emerald-50 text-emerald-700">
              <ShieldCheck className="h-5 w-5" />
            </span>
            <h3 className="mt-3 text-sm font-bold text-abyss-900">Strict CSP, enforced twice</h3>
            <p className="mt-1 text-[12px] leading-relaxed text-slate-500">
              <code className="font-mono">default-src 'self'</code>,{" "}
              <code className="font-mono">connect-src 'self'</code>, no <code className="font-mono">object-src</code>.
              A runtime guard also patches <code className="font-mono">fetch</code>,{" "}
              <code className="font-mono">XMLHttpRequest</code>, <code className="font-mono">WebSocket</code>,{" "}
              <code className="font-mono">EventSource</code> and <code className="font-mono">sendBeacon</code>, so even
              a compromised dependency cannot phone home.
            </p>
          </div>
          <div className="card p-4">
            <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-rose-50 text-rose-700">
              <Trash2 className="h-5 w-5" />
            </span>
            <h3 className="mt-3 text-sm font-bold text-abyss-900">Memory hygiene &amp; instant wipe</h3>
            <p className="mt-1 text-[12px] leading-relaxed text-slate-500">
              Every generated blob URL is revoked with <code className="font-mono">URL.revokeObjectURL()</code>{" "}
              immediately after download. The persistent button releases all buffers, clears the pdf.js worker
              documents and resets the workspace.
            </p>
          </div>
          <div className="card p-4">
            <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-abyss-50 text-abyss-700">
              <Building2 className="h-5 w-5" />
            </span>
            <h3 className="mt-3 text-sm font-bold text-abyss-900">Self-host in your own network</h3>
            <p className="mt-1 text-[12px] leading-relaxed text-slate-500">
              The Dockerfile runs a dependency-free Node server as a non-root user with a read-only root filesystem and a
              RAM-backed tmpfs for the optional workspace. Put it behind your existing SSO; a static-only nginx image is
              also included.
            </p>
          </div>
        </section>

        <Notice tone="info" title="HIPAA compliance note">
          No web application is officially “HIPAA certified”. In local mode ClearPacket&rsquo;s client-side
          architecture <strong>keeps PHI off every server</strong>; the optional temporary workspace stores files
          encrypted (AES-256-GCM, in-memory key) and deletes them after 30 minutes of inactivity. Either way,
          trusted billing agencies remain
          responsible for endpoint safeguards, device encryption, trusted browsers without data-scraping
          extensions, and deleting downloaded files after submission. The full threat model lives in{" "}
          <span className="font-mono">SECURITY.md</span>.
        </Notice>
      </main>

      <Footer />
    </>
  );
}

export function Workspace({ toolId, onBack }: { toolId: ToolId; onBack: () => void }) {
  const { files, mode, server } = useSession();
  const tool = TOOL_BY_ID[toolId];
  const Component = TOOL_COMPONENTS[toolId];
  const needsPdf = toolId !== "convert";

  return (
    <>
      <main className="mx-auto max-w-[1500px] px-4 py-5 lg:px-6">
        <button
          onClick={onBack}
          className="mb-3 inline-flex items-center gap-1.5 text-xs font-bold text-abyss-700 hover:text-abyss-900"
        >
          <ArrowLeft className="h-3.5 w-3.5" /> All tools
        </button>

        {needsPdf && !files.length ? (
          <div className="space-y-4">
            <div className="card p-4">
              <h2 className="text-lg font-bold text-abyss-900">{tool.title}</h2>
              <p className="mt-1 text-[13px] text-slate-500">{tool.blurb}</p>
            </div>
            <Dropzone />
            <Notice tone="info" title={mode === "server" ? "Temporary server workspace" : "Nothing is uploaded"}>
              {mode === "server"
                ? `Files are stored encrypted in a temporary workspace (${formatBytes(server.maxBytes, 0)} max) and deleted after ${Math.round(server.idleMs / 60000)} minutes of inactivity, when you clear the session, or when the tab closes.`
                : "Files are read into an ArrayBuffer held by this React tree. Close the tab and it is gone."}
            </Notice>
          </div>
        ) : (
          <>
            <Dropzone compact />
            <div className="mt-4">
              <Component />
            </div>
          </>
        )}
      </main>
      <Footer />
    </>
  );
}
