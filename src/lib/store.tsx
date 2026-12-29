import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { GoneError, checkPdf, connect, latest, type Backend, type Change, type Doc, type Progress } from './backend';
import { formatLeft, plural, saveBlob, stem } from './format';
import { explain } from './ops';

export interface Notice { id: number; kind: 'good' | 'bad'; text: string }

interface Store {
  backend: Backend | null;
  docs: Doc[];
  active: Doc | null;
  setActive(id: string): void;
  notices: Notice[];
  notify(kind: Notice['kind'], text: string): void;
  dismiss(id: number): void;
  upload(files: File[], onProgress?: (name: string, fraction: number) => void): Promise<Doc[]>;
  createDoc(name: string, data: Blob, change: Change): Promise<Doc>;
  saveVersion(id: string, data: Blob, change: Change, onProgress?: Progress): Promise<Doc>;
  restore(id: string, n: number): Promise<void>;
  removeVersions(id: string, ns: number[]): Promise<void>;
  removeDoc(id: string): Promise<void>;
  wipe(): Promise<void>;
  download(doc: Doc, n: number): Promise<void>;
  getBlob(id: string, n: number): Promise<Blob>;
  /** Unsaved work in the open tool, described for the "leave anyway?" question. */
  dirty: string | null;
  setDirty(what: string | null): void;
}

const Ctx = createContext<Store>(null!);
export const useStore = () => useContext(Ctx);

export function versionName(doc: Doc, n: number) { return n === 1 ? `${stem(doc.name)}.pdf` : `${stem(doc.name)} (version ${n}).pdf`; }

export function StoreProvider({ children }: { children: ReactNode }) {
  const [backend, setBackend] = useState<Backend | null>(null);
  const [docs, setDocs] = useState<Doc[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [notices, setNotices] = useState<Notice[]>([]);
  const [dirty, setDirty] = useState<string | null>(null);
  const known = useRef(new Map<string, string>()); // id -> name, to say which file expired
  const nextNotice = useRef(1);

  const notify = useCallback((kind: Notice['kind'], text: string) => {
    const id = nextNotice.current++;
    setNotices(n => [...n.slice(-2), { id, kind, text }]);
    if (kind === 'good') setTimeout(() => setNotices(n => n.filter(x => x.id !== id)), 6000);
  }, []);
  const dismiss = useCallback((id: number) => setNotices(n => n.filter(x => x.id !== id)), []);

  const put = useCallback((doc: Doc) => {
    known.current.set(doc.id, doc.name);
    setDocs(all => (all.some(d => d.id === doc.id) ? all.map(d => (d.id === doc.id ? doc : d)) : [...all, doc]));
  }, []);

  const refresh = useCallback(async (b: Backend) => {
    try {
      const list = await b.list();
      const ids = new Set(list.map(d => d.id));
      for (const [id, name] of known.current) {
        if (ids.has(id)) continue;
        known.current.delete(id);
        notify('bad', `"${name}" and its versions were deleted after ${plural(Math.round(b.idleMs / 60_000), 'minute')} without activity.`);
      }
      list.forEach(d => known.current.set(d.id, d.name));
      setDocs(list);
    } catch { /* offline: keep showing what we have and try again on the next round */ }
  }, [notify]);

  useEffect(() => { void connect().then(async b => { await refresh(b); setBackend(b); }); }, [refresh]);

  // Keep the list in step with deletions.
  useEffect(() => {
    if (!backend) return;
    const run = () => void refresh(backend);
    const timer = setInterval(run, 30_000);
    const soonest = Math.min(...docs.map(d => d.expiresAt));
    const atExpiry = Number.isFinite(soonest) ? setTimeout(run, Math.max(1000, soonest - Date.now() + 1500)) : undefined;
    const onShow = () => { if (!document.hidden) run(); };
    document.addEventListener('visibilitychange', onShow);
    return () => { clearInterval(timer); clearTimeout(atExpiry); document.removeEventListener('visibilitychange', onShow); };
  }, [backend, docs, refresh]);

  const active = docs.find(d => d.id === activeId) ?? docs[docs.length - 1] ?? null;

  // Working on a PDF restarts its countdown.
  const lastTouch = useRef(0);
  const touchId = active?.id;
  useEffect(() => {
    if (!backend || !touchId) return;
    lastTouch.current = 0;
    const gap = Math.min(30_000, backend.idleMs / 6);
    const onUse = () => {
      if (Date.now() - lastTouch.current < gap) return;
      lastTouch.current = Date.now();
      backend.touch(touchId).then(put, e => { if (e instanceof GoneError) void refresh(backend); });
    };
    const events = ['pointerdown', 'keydown', 'wheel', 'touchmove'] as const;
    events.forEach(e => window.addEventListener(e, onUse, { passive: true }));
    return () => events.forEach(e => window.removeEventListener(e, onUse));
  }, [backend, touchId, put, refresh]);

  // Leaving loses unsaved marks, and without a server it loses the files too.
  const atRisk = dirty !== null || (backend?.kind === 'browser' && docs.length > 0);
  useEffect(() => {
    if (!atRisk) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [atRisk]);

  const value = useMemo<Store>(() => {
    const b = () => { if (!backend) throw new Error('Still starting up'); return backend; };
    const guard = async <T,>(job: Promise<T>) => {
      try { return await job; } catch (e) { if (e instanceof GoneError) void refresh(b()); throw e; }
    };
    const createDoc: Store['createDoc'] = async (name, data, change) => {
      const doc = await b().create(name, data, change);
      put(doc);
      setActiveId(doc.id);
      return doc;
    };
    return {
      backend, docs, active, setActive: setActiveId, notices, notify, dismiss, dirty, setDirty, createDoc,
      async upload(files, onProgress) {
        const done: Doc[] = [];
        for (const file of files) {
          try {
            await checkPdf(file, file.name, b().maxFileBytes);
            onProgress?.(file.name, 0);
            const doc = await b().create(file.name, file, { action: 'Uploaded' }, f => onProgress?.(file.name, f));
            put(doc);
            done.push(doc);
          } catch (e) { notify('bad', explain(e)); }
        }
        if (done.length) setActiveId(done[done.length - 1].id);
        return done;
      },
      async saveVersion(id, data, change, onProgress) {
        const doc = await guard(b().addVersion(id, data, change, onProgress));
        put(doc);
        notify('good', `Saved as version ${latest(doc).n}.`);
        return doc;
      },
      async restore(id, n) { const doc = await guard(b().restore(id, n)); put(doc); notify('good', `Version ${n} is current again, saved as version ${latest(doc).n}.`); },
      async removeVersions(id, ns) { for (const n of ns) put(await guard(b().removeVersion(id, n))); },
      async removeDoc(id) { known.current.delete(id); await b().remove(id); setDocs(d => d.filter(x => x.id !== id)); },
      async wipe() { await b().wipe(); known.current.clear(); setDocs([]); setActiveId(null); setDirty(null); },
      getBlob: (id, n) => guard(b().getBlob(id, n)),
      async download(doc, n) {
        try {
          put(await guard(b().touch(doc.id))); // confirms the file still exists before the browser follows the link
          const link = b().link(doc.id, n);
          if (!link) return saveBlob(await b().getBlob(doc.id, n), versionName(doc, n));
          const a = document.createElement('a');
          a.href = link;
          a.download = versionName(doc, n);
          document.body.append(a);
          a.click();
          a.remove();
        } catch (e) { notify('bad', explain(e)); }
      },
    };
  }, [backend, docs, active, notices, notify, dismiss, dirty, put, refresh]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function TimeLeft({ doc }: { doc: Doc }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);
  const { backend } = useStore();
  const left = Math.min(doc.expiresAt - now, backend?.idleMs ?? Infinity);
  return <span className={left < 5 * 60_000 ? 'font-semibold text-danger' : ''}>Deletes in <span className="tabular-nums">{formatLeft(left)}</span></span>;
}
