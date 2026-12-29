import { History, PenLine, Trash2 } from 'lucide-react';
import { Downloads } from '../components/FileActions';
import { UploadArea } from '../components/UploadArea';
import { Button, IconButton, Note, useConfirm } from '../components/ui';
import { latest, type Doc } from '../lib/backend';
import { formatBytes, plural } from '../lib/format';
import { TimeLeft, useStore } from '../lib/store';
import { GROUPS } from '../lib/tools';

export default function Home() {
  const { backend, docs, setActive } = useStore();
  const minutes = Math.round((backend?.idleMs ?? 0) / 60_000);
  return (
    <div className="space-y-10">
      <section className="space-y-5">
        <div>
          <h1 className="text-2xl font-bold tracking-tight sm:text-3xl">Edit your PDFs, then download them</h1>
          <p className="mt-2 max-w-2xl leading-relaxed text-muted">Every change is saved as a new version, and your original stays as you uploaded it. Files are deleted after {minutes} minutes without activity, so download what you need before you leave.</p>
        </div>
        {backend?.kind === 'browser' && <Note><strong>Server storage is not connected here.</strong> Files stay in this browser tab, with the same size limit and timer, and are lost if you refresh or close it.</Note>}
        <UploadArea compact={docs.length > 0} onUploaded={ds => { if (ds.length === 1) location.hash = '#/edit'; }} />
      </section>

      {docs.length > 0 && (
        <section>
          <h2 className="text-lg font-bold">Your files</h2>
          <ul className="mt-3 divide-y divide-line rounded-lg border border-line bg-white">
            {[...docs].reverse().map(d => <FileRow key={d.id} doc={d} onOpen={() => setActive(d.id)} />)}
          </ul>
        </section>
      )}

      <section className="grid gap-x-8 gap-y-8 md:grid-cols-3">
        {GROUPS.map(g => (
          <div key={g.name}>
            <h2 className="border-b border-line pb-2 text-lg font-bold">{g.name}</h2>
            <ul className="mt-1">
              {g.tools.map(({ id, name, about, icon: Icon }) => (
                <li key={id}>
                  <a href={`#/${id}`} className="group -mx-2 flex items-start gap-3 rounded-md px-2 py-2.5 hover:bg-wash">
                    <Icon className="mt-0.5 size-5 shrink-0 text-brand" strokeWidth={1.8} aria-hidden />
                    <span><span className="block font-semibold group-hover:text-brand">{name}</span><span className="block text-sm text-muted">{about}</span></span>
                  </a>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </section>
    </div>
  );
}

function FileRow({ doc, onOpen }: { doc: Doc; onOpen: () => void }) {
  const { removeDoc, notify } = useStore();
  const { ask, dialog } = useConfirm();
  const v = latest(doc);
  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-3 p-4">
      <div className="min-w-0 flex-[1_1_18rem]">
        <p className="truncate font-semibold">{doc.name}</p>
        <p className="mt-0.5 text-sm text-muted">{v.n === 1 ? 'Original' : `Version ${v.n}: ${v.action.toLowerCase()}`}, {formatBytes(v.size)}. <TimeLeft doc={doc} /></p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button look="primary" onClick={() => { onOpen(); location.hash = '#/edit'; }}><PenLine className="size-4" aria-hidden /> Edit</Button>
        <Downloads doc={doc} />
        <Button look="quiet" onClick={() => { onOpen(); location.hash = '#/history'; }}><History className="size-4" aria-hidden /> {plural(doc.versions.length, 'version')}</Button>
        <IconButton label={`Delete ${doc.name}`} className="hover:text-danger" onClick={async () => {
          if (!(await ask({ title: `Delete ${doc.name}?`, body: 'The file and all of its versions are deleted now. This cannot be undone.', yes: 'Delete file', danger: true }))) return;
          try { await removeDoc(doc.id); notify('good', 'File deleted.'); } catch { notify('bad', 'The file could not be deleted. Try again.'); }
        }}><Trash2 className="size-4" /></IconButton>
      </div>
      {dialog}
    </li>
  );
}
