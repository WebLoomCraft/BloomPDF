import { useEffect, useMemo, useRef, useState } from 'react';
import { Hand, SquareDashed, Undo2, X } from 'lucide-react';
import { Button, Check, Note, useConfirm, useTask } from '../components/ui';
import { Stage, type Opened } from '../components/pdf';
import { latest } from '../lib/backend';
import { describePages, plural } from '../lib/format';
import { runOp, UserError } from '../lib/ops';
import { openPdf, pageText, pagesToJpeg, type Box } from '../lib/render';
import { useStore } from '../lib/store';

type Drawn = Box & { key: number };

export default function RedactTool({ doc, blob, pdf, pages }: Opened) {
  const { saveVersion, removeVersions, setDirty, notify } = useStore();
  const [index, setIndex] = useState(0);
  const [boxes, setBoxes] = useState<Drawn[]>([]);
  const [draft, setDraft] = useState<{ x1: number; y1: number; x2: number; y2: number } | null>(null);
  const [scrolling, setScrolling] = useState(false);
  const [everyPage, setEveryPage] = useState(false);
  const [dropOld, setDropOld] = useState(false);
  const task = useTask();
  const { ask, dialog } = useConfirm();
  const layer = useRef<HTMLDivElement>(null);
  const key = useRef(0);
  const marked = useMemo(() => new Set(boxes.map(b => b.page)), [boxes]);

  useEffect(() => { setDirty(boxes.length ? `${plural(boxes.length, 'area')} not redacted yet` : null); return () => setDirty(null); }, [boxes.length, setDirty]);

  const at = (e: React.PointerEvent) => {
    const r = layer.current!.getBoundingClientRect();
    return [Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), Math.min(1, Math.max(0, (e.clientY - r.top) / r.height))];
  };
  const end = () => {
    if (!draft) return;
    const b = { page: index, x: Math.min(draft.x1, draft.x2), y: Math.min(draft.y1, draft.y2), w: Math.abs(draft.x2 - draft.x1), h: Math.abs(draft.y2 - draft.y1) };
    setDraft(null);
    if (b.w > 0.004 && b.h > 0.003) setBoxes(all => [...all, { ...b, key: key.current++ }]);
  };

  const redact = async () => {
    const list = everyPage ? Array.from({ length: pages }, (_, i) => i) : [...marked].sort((a, b) => a - b);
    const where = describePages([...marked]);
    const ok = await ask({
      title: `Redact ${plural(boxes.length, 'area')}?`, yes: 'Redact', danger: true,
      body: <>Page{marked.size > 1 ? 's' : ''} {where} will be turned into {marked.size > 1 ? 'pictures' : 'a picture'} with the marked areas blacked out. Text on {marked.size > 1 ? 'those pages' : 'that page'} can no longer be selected or searched.{dropOld ? ' All earlier versions, including your original upload, will be deleted.' : ''}</>,
    });
    if (!ok) return;
    await task.run('Redacting', async report => {
      const images = await pagesToJpeg(pdf, list, { dpi: 200, quality: 0.9, boxes }, (n, of) => report(`Redacting page ${n} of ${of}`, n / of));
      report('Building the file', null);
      const out = await runOp('replacePages', blob, images);
      // Read the result back and confirm no text is left on the redacted pages before anything is saved.
      report('Checking the result', null);
      const check = openPdf(out);
      const result = await check.promise;
      try {
        if (result.numPages !== pages) throw new UserError('The check after redacting failed, so nothing was saved. Try again.');
        for (const i of list) if (await pageText(result, i)) throw new UserError('Text was still found on a redacted page, so nothing was saved. Turn on "Turn every page into a picture" and try again.');
      } finally { void check.destroy(); }
      const old = doc.versions.map(v => v.n);
      const saved = await saveVersion(doc.id, out, { action: 'Redacted', detail: `${plural(boxes.length, 'area')} on page${/[-,]/.test(where) ? 's' : ''} ${where}` }, f => report('Saving', f));
      if (dropOld) { await removeVersions(doc.id, old.filter(n => n !== latest(saved).n)); notify('good', 'Earlier versions deleted.'); }
    });
  };

  return (
    <div className="grid gap-5 lg:grid-cols-[1fr_18rem]">
      <div className="min-w-0">
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <Button aria-pressed={!scrolling} look={scrolling ? 'secondary' : 'primary'} onClick={() => setScrolling(false)}><SquareDashed className="size-4" aria-hidden /> Mark areas</Button>
          <Button aria-pressed={scrolling} look={scrolling ? 'primary' : 'secondary'} onClick={() => setScrolling(true)}><Hand className="size-4" aria-hidden /> Scroll</Button>
          <p className="text-sm text-muted">{scrolling ? 'Drag the page to scroll.' : 'Drag over everything that must be removed.'}</p>
        </div>
        <Stage pdf={pdf} pages={pages} index={index} onIndex={setIndex} marked={marked}>
          {() => (
            <div ref={layer} className={`absolute inset-0 select-none ${scrolling ? '' : 'touch-none cursor-crosshair'}`}
              onPointerDown={e => { if (scrolling || e.button !== 0 || (e.target as HTMLElement).closest('button')) return; e.currentTarget.setPointerCapture(e.pointerId); const [x, y] = at(e); setDraft({ x1: x, y1: y, x2: x, y2: y }); }}
              onPointerMove={e => { if (!draft) return; const [x, y] = at(e); setDraft({ ...draft, x2: x, y2: y }); }}
              onPointerUp={end} onPointerCancel={() => setDraft(null)}>
              {boxes.filter(b => b.page === index).map(b => (
                <div key={b.key} data-redaction className="absolute bg-black/80" style={{ left: `${b.x * 100}%`, top: `${b.y * 100}%`, width: `${b.w * 100}%`, height: `${b.h * 100}%` }}>
                  <button type="button" aria-label="Remove this area" onClick={() => setBoxes(all => all.filter(x => x.key !== b.key))} className="absolute -right-3 -top-3 flex size-6 items-center justify-center rounded-full border-2 border-white bg-danger text-white shadow"><X className="size-3.5" /></button>
                </div>
              ))}
              {draft && <div className="absolute border border-danger bg-black/60" style={{ left: `${Math.min(draft.x1, draft.x2) * 100}%`, top: `${Math.min(draft.y1, draft.y2) * 100}%`, width: `${Math.abs(draft.x2 - draft.x1) * 100}%`, height: `${Math.abs(draft.y2 - draft.y1) * 100}%` }} />}
            </div>
          )}
        </Stage>
      </div>
      <aside className="space-y-4 lg:sticky lg:top-4 lg:self-start">
        <div className="space-y-4 rounded-lg border border-line bg-white p-4">
          <p className="text-sm leading-relaxed text-muted">Redacted pages are rebuilt as pictures, so the text under a black box is gone, not hidden.</p>
          <Check checked={everyPage} onChange={setEveryPage}>Turn every page into a picture<span className="block text-muted">Strictest. The whole file loses searchable text.</span></Check>
          <Check checked={dropOld} onChange={setDropOld}>Delete earlier versions afterwards<span className="block text-muted">They still contain the unredacted text.</span></Check>
          <Button className="w-full" disabled={!boxes.length || task.busy} onClick={() => setBoxes(b => b.slice(0, -1))}><Undo2 className="size-4" aria-hidden /> Undo last area</Button>
          <Button look="danger" className="w-full" disabled={!boxes.length || task.busy} onClick={redact}>{boxes.length ? `Redact ${plural(boxes.length, 'area')}` : 'Redact'}</Button>
          {task.view}
        </div>
        <Note>Look through the saved file before sending it. The app removes what you mark; it does not search for the same name on other pages.</Note>
      </aside>
      {dialog}
    </div>
  );
}
