import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronLeft, ChevronRight, LockKeyhole, Minus, Plus } from 'lucide-react';
import { latest, type Doc } from '../lib/backend';
import { explain, runOp } from '../lib/ops';
import { drawPage, isPasswordError, openPdf, type Pdf } from '../lib/render';
import { useStore } from '../lib/store';
import { Button, Field, IconButton, Note, Progress, inputClass, useTask } from './ui';

export interface Opened { doc: Doc; blob: Blob; pdf: Pdf; pages: number }

/** Loads one version of a document and hands it to `children`. Asks for a password when the file has one. */
export function OpenPdf({ doc, n = latest(doc).n, children }: { doc: Doc; n?: number; children: (o: Opened) => ReactNode }) {
  const { getBlob } = useStore();
  const [state, setState] = useState<{ key: string; blob: Blob; pdf: Pdf } | { key: string; error: string } | { key: string; locked: Blob } | null>(null);
  const key = `${doc.id}/${n}`;
  useEffect(() => {
    let live = true;
    let task: ReturnType<typeof openPdf> | undefined;
    (async () => {
      let blob: Blob | undefined;
      try {
        blob = await getBlob(doc.id, n);
        if (!live) return;
        task = openPdf(blob);
        const pdf = await task.promise;
        if (live) setState({ key, blob, pdf });
      } catch (e) {
        if (!live) return;
        if (isPasswordError(e) && blob) setState({ key, locked: blob });
        else setState({ key, error: (e as Error)?.name === 'InvalidPDFException' ? 'This PDF is damaged and cannot be displayed.' : explain(e) });
      }
    })();
    return () => { live = false; void task?.destroy(); };
    // getBlob changes identity with the store; the file only needs loading when the version changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  if (!state || state.key !== key) return <div className="mx-auto max-w-sm py-20"><Progress label={`Opening ${doc.name}`} value={null} /></div>;
  if ('error' in state) return <Note kind="bad">{state.error}</Note>;
  if ('locked' in state) return <Unlock doc={doc} blob={state.locked} />;
  return <>{children({ doc, blob: state.blob, pdf: state.pdf, pages: state.pdf.numPages })}</>;
}

function Unlock({ doc, blob }: { doc: Doc; blob: Blob }) {
  const { saveVersion } = useStore();
  const [password, setPassword] = useState('');
  const task = useTask();
  return (
    <form className="mx-auto max-w-md space-y-4 rounded-lg border border-line bg-white p-6" onSubmit={e => {
      e.preventDefault();
      void task.run('Unlocking', async () => {
        const out = await runOp('unlock', blob, password);
        await saveVersion(doc.id, out, { action: 'Password removed', detail: 'Unlocked for editing' });
      });
    }}>
      <h2 className="flex items-center gap-2 text-lg font-bold"><LockKeyhole className="size-5 text-brand" aria-hidden /> This PDF needs its password</h2>
      <p className="text-sm text-muted">Unlocking saves an editable version without a password. The file you uploaded stays in the history unchanged.</p>
      <Field label="Password"><input type="password" autoComplete="off" className={inputClass} value={password} onChange={e => setPassword(e.target.value)} /></Field>
      {task.view}
      <Button type="submit" look="primary" disabled={!password || task.busy}>Unlock PDF</Button>
    </form>
  );
}

/** A small page picture, drawn when it scrolls into view. */
export function Thumb({ pdf, index, width = 150, rotate = 0 }: { pdf: Pdf; index: number; width?: number; rotate?: number }) {
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [ratio, setRatio] = useState(11 / 8.5);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let job: ReturnType<typeof drawPage> | undefined;
    setReady(false);
    const seen = new IntersectionObserver(([e]) => {
      if (!e.isIntersecting || job) return;
      job = drawPage(pdf, index, canvas.current!, w => (width * Math.min(2, devicePixelRatio)) / w);
      job.done.then(s => { if (s) { setRatio(s.h / s.w); setReady(true); } }, () => {});
    }, { rootMargin: '300px' });
    seen.observe(box.current!);
    return () => { seen.disconnect(); job?.cancel(); };
  }, [pdf, index, width]);
  const sideways = rotate % 180 !== 0;
  return (
    <div ref={box} className="flex aspect-square w-full items-center justify-center overflow-hidden">
      <canvas ref={canvas} aria-hidden className={`border border-line bg-white transition-[transform,opacity] ${ready ? '' : 'opacity-40'}`}
        style={{ aspectRatio: `1 / ${ratio}`, ...(ratio >= 1 ? { height: '100%' } : { width: '100%' }), transform: `rotate(${rotate}deg)${sideways ? ' scale(0.98)' : ''}` }} />
    </div>
  );
}

export interface StageSize { w: number; h: number; /** Screen pixels per PDF unit. */ k: number }

/** One page at reading size, with page and zoom controls, and room for a layer on top. */
export function Stage({ pdf, pages, index, onIndex, marked, children }: { pdf: Pdf; pages: number; index: number; onIndex: (i: number) => void; marked?: Set<number>; children?: (s: StageSize) => ReactNode }) {
  const frame = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [room, setRoom] = useState(0);
  const [zoom, setZoom] = useState(1);
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [entry, setEntry] = useState('');

  useEffect(() => {
    const watch = new ResizeObserver(([e]) => setRoom(Math.floor(e.contentRect.width)));
    watch.observe(frame.current!);
    return () => watch.disconnect();
  }, []);

  const width = Math.round(Math.min(room, 860) * zoom);
  useEffect(() => {
    if (!width) return;
    // Draw off screen first, so the page does not flash while zooming.
    const next = document.createElement('canvas');
    const job = drawPage(pdf, index, next, w => (width * Math.min(2, devicePixelRatio)) / w);
    setError(null);
    job.done.then(s => {
      if (!s || !canvas.current) return;
      canvas.current.width = next.width;
      canvas.current.height = next.height;
      canvas.current.getContext('2d')!.drawImage(next, 0, 0);
      next.width = 0;
      setSize(s);
    }, e => { if (e?.name !== 'RenderingCancelledException') setError(explain(e)); });
    return () => job.cancel();
  }, [pdf, index, width]);

  useEffect(() => setEntry(String(index + 1)), [index]);
  const go = (i: number) => onIndex(Math.min(pages - 1, Math.max(0, i)));

  return (
    <div className="min-w-0">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-t-lg border border-line bg-white px-2 py-1">
        <div className="flex items-center text-sm">
          <IconButton label="Previous page" disabled={index === 0} onClick={() => go(index - 1)}><ChevronLeft className="size-5" /></IconButton>
          <form onSubmit={e => { e.preventDefault(); const n = parseInt(entry, 10); if (n) go(n - 1); setEntry(String(index + 1)); }}>
            <label>Page <input inputMode="numeric" aria-label="Page number" className="mx-1 w-12 rounded border border-line px-1.5 py-1 text-center tabular-nums" value={entry} onChange={e => setEntry(e.target.value)} onBlur={() => setEntry(String(index + 1))} /> of {pages.toLocaleString()}</label>
          </form>
          <IconButton label="Next page" disabled={index >= pages - 1} onClick={() => go(index + 1)}><ChevronRight className="size-5" /></IconButton>
          {marked && marked.size > 0 && <span className="ml-1 text-muted max-sm:hidden">{marked.has(index) ? 'This page has changes' : `Changes on page ${[...marked].sort((a, b) => a - b).map(i => i + 1).slice(0, 6).join(', ')}`}</span>}
        </div>
        <div className="flex items-center text-sm">
          <IconButton label="Zoom out" disabled={zoom <= 0.5} onClick={() => setZoom(z => Math.max(0.5, z - 0.25))}><Minus className="size-4" /></IconButton>
          <span className="w-11 text-center tabular-nums">{Math.round(zoom * 100)}%</span>
          <IconButton label="Zoom in" disabled={zoom >= 3} onClick={() => setZoom(z => Math.min(3, z + 0.25))}><Plus className="size-4" /></IconButton>
        </div>
      </div>
      <div className="overflow-auto rounded-b-lg border border-t-0 border-line bg-[#dbe5e7] p-3 sm:p-5">
        <div ref={frame}>
          {error && <Note kind="bad">{error}</Note>}
          <div className="relative mx-auto bg-white shadow-md" style={{ width: width || '100%', aspectRatio: size ? `${size.w} / ${size.h}` : '8.5 / 11' }}>
            <canvas ref={canvas} className="absolute inset-0 size-full" role="img" aria-label={`Page ${index + 1}`} />
            {size && width > 0 && children?.({ ...size, k: width / size.w })}
          </div>
        </div>
      </div>
    </div>
  );
}
