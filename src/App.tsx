import { useEffect, useRef, useState, type ComponentType } from 'react';
import { ChevronLeft, HardDrive, History, Server, Trash2 } from 'lucide-react';
import { Downloads } from './components/FileActions';
import { OpenPdf, type Opened } from './components/pdf';
import { UploadArea } from './components/UploadArea';
import { Button, Note, Progress, inputClass, useConfirm, work } from './components/ui';
import { latest } from './lib/backend';
import { formatBytes, plural } from './lib/format';
import { explain } from './lib/ops';
import { StoreProvider, TimeLeft, useStore } from './lib/store';
import { TOOLS, type ToolId } from './lib/tools';
import HistoryPage from './pages/HistoryPage';
import Home from './pages/Home';
import Privacy from './pages/Privacy';
import EditTool from './tools/EditTool';
import { CompressTool, FlattenTool, FromImagesTool, LockTool, MergeTool, StampTool, TextTool, ToImagesTool } from './tools/FileTools';
import { OrganizeTool, SplitTool } from './tools/PageTools';
import RedactTool from './tools/RedactTool';

const ON_ONE_FILE: Partial<Record<ToolId, ComponentType<Opened>>> = {
  edit: EditTool, redact: RedactTool, organize: OrganizeTool, stamp: StampTool, split: SplitTool, 'to-images': ToImagesTool,
  compress: CompressTool, flatten: FlattenTool, lock: LockTool, text: TextTool,
};
const STANDALONE: Partial<Record<ToolId, ComponentType>> = { merge: MergeTool, 'from-images': FromImagesTool };

const routeNow = () => location.hash.replace(/^#\/?/, '');

export default function App() {
  return <StoreProvider><Shell /></StoreProvider>;
}

function Shell() {
  const { backend, docs, notices, dismiss, notify, wipe, dirty, setDirty } = useStore();
  const [route, setRoute] = useState(routeNow);
  const { ask, dialog } = useConfirm();
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  const routeRef = useRef(route);
  routeRef.current = route;

  // Changing page with unsaved work asks first. This also covers the browser's Back button.
  useEffect(() => {
    const onHash = async () => {
      const next = routeNow();
      if (next === routeRef.current) return;
      if (dirtyRef.current || work.running) {
        history.replaceState(null, '', `#/${routeRef.current}`);
        const question = work.running
          ? { title: 'Leave while this is still running?', body: 'Leaving now may stop it before the result is saved. Versions you already saved are kept.' }
          : { title: 'Leave without saving?', body: `${dirtyRef.current}. Leaving discards this work. Versions you already saved are kept.` };
        if (!(await ask({ ...question, yes: 'Leave', danger: true }))) return;
        setDirty(null);
        dirtyRef.current = null;
        history.replaceState(null, '', `#/${next}`);
      }
      setRoute(next);
      window.scrollTo(0, 0);
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, [ask, setDirty]);

  const tool = TOOLS.find(t => t.id === route);
  useEffect(() => { document.title = `${tool?.name ?? (route === 'history' ? 'Version history' : route === 'privacy' ? 'Privacy and hosting' : 'Edit PDFs')} | RedactPDF`; }, [tool, route]);

  const wipeAll = async () => {
    if (!(await ask({ title: 'Delete all files?', body: `${plural(docs.length, 'file')} and every version ${backend?.kind === 'server' ? 'will be deleted from the server' : 'will be cleared from this tab'} now. This cannot be undone.`, yes: 'Delete all files', danger: true }))) return;
    try { await wipe(); location.hash = '#/'; notify('good', 'All files and versions deleted.'); } catch (e) { notify('bad', explain(e)); }
  };
  const link = (to: string, name: string, on: boolean) => <a href={`#/${to}`} aria-current={on ? 'page' : undefined} className={`whitespace-nowrap rounded-md px-3 py-2 text-sm font-semibold ${on ? 'bg-white/15 text-white' : 'text-white/80 hover:text-white'}`}>{name}</a>;

  return (
    <div className="flex min-h-dvh flex-col">
      <header className="bg-brand text-white">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-x-6 gap-y-1 px-4 py-2.5">
          <a href="#/" className="flex items-center gap-2.5 text-lg font-bold tracking-tight">
            <svg viewBox="0 0 24 24" className="size-6" aria-hidden><path d="M5 1.5h9.5L20 7v15.5H5z" fill="#fff" /><path d="M14.5 1.5V7H20z" fill="#9fc3cb" /><path d="M8 11h9v3H8z" fill="#0a3845" /><path d="M8 16.5h6v1.5H8z" fill="#9fc3cb" /></svg>
            RedactPDF
          </a>
          <nav aria-label="Main" className="order-3 -mx-1 flex w-full sm:order-none sm:mx-0 sm:w-auto">{link('', 'Files', route === '' || !!tool)}{link('history', 'Version history', route === 'history')}{link('privacy', 'Privacy', route === 'privacy')}</nav>
          <button type="button" disabled={!docs.length} onClick={wipeAll} className="ml-auto inline-flex min-h-10 items-center gap-2 rounded-md border border-white/40 px-3 text-sm font-semibold hover:bg-white/10 disabled:opacity-40"><Trash2 className="size-4" aria-hidden /> Delete all files</button>
        </div>
      </header>

      <main className="mx-auto w-full max-w-7xl flex-1 px-4 py-6 sm:py-8">
        {!backend ? <div className="mx-auto max-w-sm py-24"><Progress label="Starting" value={null} /></div>
          : tool ? <ToolPage key={tool.id} id={tool.id} name={tool.name} />
          : route === 'history' ? <HistoryPage /> : route === 'privacy' ? <Privacy /> : <Home />}
      </main>

      <footer className="border-t border-line">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-2 px-4 py-4 text-sm text-muted">
          {backend && <p className="flex items-center gap-2">{backend.kind === 'server' ? <><Server className="size-4" aria-hidden /> Files are stored on this server temporarily</> : <><HardDrive className="size-4" aria-hidden /> Files are in this browser tab only</>}</p>}
          <p>Open source, MIT license</p>
        </div>
      </footer>

      <div className="pointer-events-none fixed inset-x-0 bottom-0 z-40 mx-auto max-w-md space-y-2 p-4" aria-live="polite">
        {notices.map(n => <div key={n.id} className="pointer-events-auto shadow-lg"><Note kind={n.kind} onClose={() => dismiss(n.id)}>{n.text}</Note></div>)}
      </div>
      {dialog}
    </div>
  );
}

function ToolPage({ id, name }: { id: ToolId; name: string }) {
  const { docs, active, setActive, dirty, setDirty } = useStore();
  const { ask, dialog } = useConfirm();
  const Tool = ON_ONE_FILE[id];
  const Alone = STANDALONE[id];
  const change = async (to: string) => {
    if ((dirty || work.running) && !(await ask({ title: 'Switch files without saving?', body: `${work.running ? 'Work on this file is still running' : dirty}. Switching discards it.`, yes: 'Switch', danger: true }))) return;
    setDirty(null);
    setActive(to);
  };
  return (
    <div className="space-y-5">
      <div>
        <a href="#/" className="-ml-1 inline-flex items-center gap-0.5 text-sm font-semibold text-brand hover:underline"><ChevronLeft className="size-4" aria-hidden /> Files and tools</a>
        <h1 className="mt-1 text-2xl font-bold tracking-tight">{name}</h1>
      </div>
      {Alone ? <Alone /> : !Tool ? null : !active ? <UploadArea title={`Upload a PDF to ${id === 'edit' ? 'edit' : 'start'}`} /> : (
        <>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-3 rounded-lg border border-line bg-white p-3 sm:px-4">
            <div className="min-w-0 flex-[1_1_16rem]">
              {docs.length > 1 ? <select aria-label="File" className={`${inputClass} max-w-md font-semibold`} value={active.id} onChange={e => void change(e.target.value)}>{docs.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}</select> : <p className="truncate font-semibold">{active.name}</p>}
              <p className="mt-1 text-sm text-muted">{latest(active).n === 1 ? 'Original' : `Version ${latest(active).n}`}, {formatBytes(latest(active).size)}. <TimeLeft doc={active} /></p>
            </div>
            <div className="flex flex-wrap gap-2">
              <Downloads doc={active} strong />
              <Button look="quiet" onClick={() => { location.hash = '#/history'; }}><History className="size-4" aria-hidden /> History</Button>
            </div>
          </div>
          <OpenPdf doc={active}>{o => <Tool {...o} />}</OpenPdf>
        </>
      )}
      {dialog}
    </div>
  );
}
