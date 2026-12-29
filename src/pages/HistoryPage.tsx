import { useState } from 'react';
import { Download, Eye, RotateCcw, Trash2 } from 'lucide-react';
import { Downloads } from '../components/FileActions';
import { OpenPdf, Stage } from '../components/pdf';
import { Button, Modal, Note, inputClass, useConfirm } from '../components/ui';
import { latest, type Doc, type Version } from '../lib/backend';
import { RELEASES } from '../lib/changelog';
import { formatBytes, formatTime, plural } from '../lib/format';
import { explain } from '../lib/ops';
import { TimeLeft, useStore } from '../lib/store';

export default function HistoryPage() {
  const { docs, active, setActive } = useStore();
  const [tab, setTab] = useState<'file' | 'app'>('file');
  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <h1 className="text-2xl font-bold tracking-tight sm:text-3xl">Version history</h1>
      <div role="tablist" className="flex gap-6 border-b border-line">
        {([['file', 'Your PDFs'], ['app', 'App updates']] as const).map(([id, name]) => (
          <button key={id} type="button" role="tab" aria-selected={tab === id} onClick={() => setTab(id)} className={`-mb-px border-b-2 pb-2.5 font-semibold ${tab === id ? 'border-brand text-brand' : 'border-transparent text-muted hover:text-ink'}`}>{name}</button>
        ))}
      </div>
      {tab === 'app' ? <AppUpdates /> : !active ? (
        <div className="rounded-lg border border-line bg-white px-6 py-12 text-center">
          <p className="font-semibold">No files yet</p>
          <p className="mt-1 text-muted">Upload a PDF and every change you save to it is listed here.</p>
          <a href="#/" className="mt-4 inline-block font-semibold text-brand underline underline-offset-2">Upload a PDF</a>
        </div>
      ) : (
        <>
          {docs.length > 1 && <label className="block max-w-md"><span className="text-sm font-semibold">File</span><select className={`${inputClass} mt-1.5`} value={active.id} onChange={e => setActive(e.target.value)}>{docs.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}</select></label>}
          <DocHistory key={active.id} doc={active} />
        </>
      )}
    </div>
  );
}

function DocHistory({ doc }: { doc: Doc }) {
  const { download, restore, removeVersions, notify } = useStore();
  const [viewing, setViewing] = useState<Version | null>(null);
  const [busy, setBusy] = useState(false);
  const { ask, dialog } = useConfirm();
  const current = latest(doc);
  const act = async (job: () => Promise<void>) => { setBusy(true); try { await job(); } catch (e) { notify('bad', explain(e)); } finally { setBusy(false); } };
  const total = doc.versions.reduce((s, v) => s + v.size, 0);
  const redactedAt = doc.versions.filter(v => v.action === 'Redacted').at(-1);
  const hasUnredacted = redactedAt && doc.versions.some(v => v.n < redactedAt.n);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0"><h2 className="truncate text-lg font-bold">{doc.name}</h2><p className="text-sm text-muted">{plural(doc.versions.length, 'version')}, {formatBytes(total)} in all. <TimeLeft doc={doc} /></p></div>
        <div className="flex flex-wrap gap-2"><Downloads doc={doc} strong /></div>
      </div>
      {hasUnredacted && <Note>Versions before number {redactedAt.n} still contain the text you redacted. Delete them here if they should not be kept.</Note>}
      <ol className="rounded-lg border border-line bg-white">
        {[...doc.versions].reverse().map(v => (
          <li key={v.n} className="grid grid-cols-[2.75rem_1fr] gap-x-3 border-b border-line p-4 last:border-b-0 sm:grid-cols-[2.75rem_1fr_auto]">
            <span className={`flex size-10 items-center justify-center rounded-full text-sm font-bold tabular-nums ${v === current ? 'bg-brand text-white' : 'bg-wash text-ink'}`} aria-label={`Version ${v.n}`}>{v.n}</span>
            <div className="min-w-0">
              <p className="font-semibold">{v.action}{v === current && <span className="ml-2 font-normal text-good">Current</span>}</p>
              {v.detail && <p className="break-words text-sm">{v.detail}</p>}
              <p className="mt-0.5 text-sm text-muted"><time dateTime={new Date(v.createdAt).toISOString()}>{formatTime(v.createdAt)}</time>, {formatBytes(v.size)}</p>
            </div>
            <div className="col-start-2 -ml-3.5 mt-1 flex flex-wrap items-center gap-x-1 sm:col-start-3 sm:row-start-1 sm:ml-0 sm:mt-0">
              <Button look="quiet" onClick={() => setViewing(v)}><Eye className="size-4" aria-hidden /> View</Button>
              <Button look="quiet" onClick={() => download(doc, v.n)}><Download className="size-4" aria-hidden /> Download</Button>
              {v !== current && <Button look="quiet" disabled={busy} onClick={() => act(() => restore(doc.id, v.n))}><RotateCcw className="size-4" aria-hidden /> Restore</Button>}
              {v !== current && <Button look="quiet" className="hover:text-danger" disabled={busy} aria-label={`Delete version ${v.n}`} onClick={async () => {
                if (await ask({ title: `Delete version ${v.n}?`, body: v.n === 1 ? 'This is the file you uploaded. Once deleted it cannot be downloaded from here again.' : 'This version cannot be restored afterwards.', yes: 'Delete version', danger: true })) await act(() => removeVersions(doc.id, [v.n]));
              }}><Trash2 className="size-4" aria-hidden /></Button>}
            </div>
          </li>
        ))}
      </ol>
      <p className="text-sm text-muted">Restoring adds a new version on top, so nothing in the list is lost.</p>
      {viewing && <Modal wide title={`Version ${viewing.n}: ${viewing.action}`} onClose={() => setViewing(null)}><OpenPdf doc={doc} n={viewing.n}>{o => <Viewer {...o} />}</OpenPdf></Modal>}
      {dialog}
    </div>
  );
}

function Viewer({ pdf, pages }: { pdf: Parameters<typeof Stage>[0]['pdf']; pages: number }) {
  const [index, setIndex] = useState(0);
  return <Stage pdf={pdf} pages={pages} index={index} onIndex={setIndex} />;
}

function AppUpdates() {
  return (
    <div className="space-y-8">
      {RELEASES.map(r => (
        <section key={r.version}>
          <h2 className="text-lg font-bold">Version {r.version}: {r.title}</h2>
          <ul className="mt-3 divide-y divide-line rounded-lg border border-line bg-white">
            {r.changes.map(c => <li key={c.text} className="grid gap-x-4 px-4 py-3 text-sm sm:grid-cols-[5rem_1fr]"><span className={`font-semibold ${c.kind === 'Fixed' ? 'text-good' : c.kind === 'New' ? 'text-brand' : 'text-muted'}`}>{c.kind}</span><span className="leading-relaxed">{c.text}</span></li>)}
          </ul>
        </section>
      ))}
    </div>
  );
}
