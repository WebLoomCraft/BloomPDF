import { useEffect, useState } from 'react';
import { ArrowLeft, ArrowRight, Copy, RotateCw, Trash2 } from 'lucide-react';
import { Button, Choice, Field, IconButton, Note, inputClass, useTask } from '../components/ui';
import { Thumb, type Opened } from '../components/pdf';
import { describePages, parseRanges, plural, saveBlob, stem, uid } from '../lib/format';
import { runOp, UserError } from '../lib/ops';
import { useStore } from '../lib/store';

export function OrganizeTool({ doc, blob, pdf, pages }: Opened) {
  const { saveVersion, setDirty } = useStore();
  const start = () => Array.from({ length: pages }, (_, index) => ({ id: uid(), index, rotate: 0 }));
  const [items, setItems] = useState(start);
  const [dragging, setDragging] = useState<string | null>(null);
  const task = useTask();
  const kept = new Set(items.map(i => i.index));
  const removed = Array.from({ length: pages }, (_, i) => i).filter(i => !kept.has(i));
  const turned = items.filter(i => i.rotate).length;
  const copies = items.length - kept.size;
  const order = items.map(i => i.index).filter((v, i, a) => a.indexOf(v) === i);
  const moved = order.some((v, i) => i > 0 && v < order[i - 1]);
  const changes = [moved && 'reordered pages', turned && `rotated ${plural(turned, 'page')}`, copies && `duplicated ${plural(copies, 'page')}`, removed.length && `deleted page${removed.length > 1 ? 's' : ''} ${describePages(removed)}`].filter(Boolean).join(', ');
  useEffect(() => { setDirty(changes ? 'Page changes not saved yet' : null); return () => setDirty(null); }, [changes, setDirty]);

  const move = (from: number, to: number) => setItems(all => { const a = [...all]; const [x] = a.splice(from, 1); a.splice(to, 0, x); return a; });
  const save = () => task.run('Building the file', async report => {
    const [out] = await runOp('pickPages', blob, [items.map(({ index, rotate }) => ({ index, rotate }))]);
    await saveVersion(doc.id, out, { action: 'Organized pages', detail: changes[0].toUpperCase() + changes.slice(1) }, f => report('Saving', f));
  });

  return (
    <div className="space-y-4">
      <div className="sticky top-0 z-10 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-white p-3">
        <p className="text-sm text-muted">{changes ? changes[0].toUpperCase() + changes.slice(1) : 'Drag pages, or use the arrows, to change the order.'}</p>
        <div className="flex gap-2">
          <Button disabled={!changes || task.busy} onClick={() => setItems(start())}>Reset</Button>
          <Button look="primary" disabled={!changes || !items.length || task.busy} onClick={save}>Save as new version</Button>
        </div>
      </div>
      {task.view}
      {!items.length && <Note kind="bad">A PDF needs at least one page. Use Reset to bring the pages back.</Note>}
      <ol className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
        {items.map((it, i) => (
          <li key={it.id} draggable onDragStart={() => setDragging(it.id)} onDragEnd={() => setDragging(null)}
            onDragOver={e => { e.preventDefault(); const from = items.findIndex(x => x.id === dragging); if (from >= 0 && from !== i) move(from, i); }}
            className={`cursor-grab rounded-lg border bg-white p-2 ${dragging === it.id ? 'border-brand opacity-50' : 'border-line'}`}>
            <Thumb pdf={pdf} index={it.index} rotate={it.rotate} />
            <p className="mt-2 text-center text-sm tabular-nums">{i + 1}{it.index !== i && <span className="text-muted"> (was {it.index + 1})</span>}</p>
            <div className="mt-1 flex flex-wrap justify-center">
              <IconButton label={`Move page ${i + 1} earlier`} className="size-8" disabled={i === 0} onClick={() => move(i, i - 1)}><ArrowLeft className="size-4" /></IconButton>
              <IconButton label={`Move page ${i + 1} later`} className="size-8" disabled={i === items.length - 1} onClick={() => move(i, i + 1)}><ArrowRight className="size-4" /></IconButton>
              <IconButton label={`Rotate page ${i + 1}`} className="size-8" onClick={() => setItems(all => all.map(x => (x.id === it.id ? { ...x, rotate: (x.rotate + 90) % 360 } : x)))}><RotateCw className="size-4" /></IconButton>
              <IconButton label={`Duplicate page ${i + 1}`} className="size-8" onClick={() => setItems(all => [...all.slice(0, i + 1), { ...it, id: uid() }, ...all.slice(i + 1)])}><Copy className="size-4" /></IconButton>
              <IconButton label={`Delete page ${i + 1}`} className="size-8 hover:text-danger" onClick={() => setItems(all => all.filter(x => x.id !== it.id))}><Trash2 className="size-4" /></IconButton>
            </div>
          </li>
        ))}
      </ol>
      <p className="text-sm text-muted">Fillable form fields become fixed text when pages are rearranged.</p>
    </div>
  );
}

export function SplitTool({ doc, blob, pdf, pages }: Opened) {
  const { createDoc } = useStore();
  const [mode, setMode] = useState<'pages' | 'every'>('pages');
  const [ranges, setRanges] = useState('1');
  const [every, setEvery] = useState('1');
  const [output, setOutput] = useState<'one' | 'zip'>('one');
  const [made, setMade] = useState<string | null>(null);
  const task = useTask();
  let chosen: number[] = [];
  let problem: string | null = null;
  try { chosen = parseRanges(ranges, pages); } catch (e) { problem = (e as Error).message; }
  const picked = new Set(chosen);
  const toggle = (i: number) => setRanges(describePages(picked.has(i) ? chosen.filter(x => x !== i) : [...chosen, i]));
  const step = Math.floor(Number(every));
  const stepOk = step >= 1 && step < pages;

  const zip = async (groups: number[][], names: (g: number[]) => string) => {
    const parts = await runOp('pickPages', blob, groups.map(g => g.map(index => ({ index, rotate: 0 }))));
    const { default: JSZip } = await import('jszip');
    const file = new JSZip();
    parts.forEach((p, i) => file.file(names(groups[i]), p));
    saveBlob(await file.generateAsync({ type: 'blob' }), `${stem(doc.name)} split.zip`);
    setMade(`Downloaded ${plural(parts.length, 'PDF')} in a ZIP file.`);
  };
  const label = (g: number[]) => `${stem(doc.name)} p${describePages(g).replace(/, /g, '_')}.pdf`;
  const run = () => task.run('Splitting', async () => {
    setMade(null);
    if (mode === 'every') return zip(Array.from({ length: Math.ceil(pages / step) }, (_, g) => Array.from({ length: Math.min(step, pages - g * step) }, (_, i) => g * step + i)), label);
    if (output === 'zip') return zip(chosen.map(i => [i]), label);
    const [out] = await runOp('pickPages', blob, [chosen.map(index => ({ index, rotate: 0 }))]);
    if (!out) throw new UserError('Choose at least one page.');
    saveBlob(out, label(chosen));
    await createDoc(label(chosen), out, { action: 'Extracted', detail: `Pages ${describePages(chosen)} of ${doc.name}` });
  });

  return (
    <div className="grid gap-5 lg:grid-cols-[1fr_20rem]">
      <ol className="order-2 grid grid-cols-3 gap-3 sm:grid-cols-4 lg:order-1 lg:grid-cols-5">
        {Array.from({ length: pages }, (_, i) => (
          <li key={i}>
            <button type="button" disabled={mode === 'every'} aria-pressed={mode === 'pages' && picked.has(i)} onClick={() => toggle(i)} className={`w-full rounded-lg border-2 bg-white p-2 ${mode === 'pages' && picked.has(i) ? 'border-brand' : 'border-line'} ${mode === 'every' && stepOk && Math.floor(i / step) % 2 ? 'bg-wash' : ''}`}>
              <Thumb pdf={pdf} index={i} />
              <span className="mt-1 block text-sm tabular-nums">Page {i + 1}</span>
            </button>
          </li>
        ))}
      </ol>
      <aside className="order-1 h-fit space-y-4 rounded-lg border border-line bg-white p-4 lg:sticky lg:top-4 lg:order-2">
        <Choice label="How to split" value={mode} onChange={setMode} options={[{ value: 'pages', label: 'Take out certain pages' }, { value: 'every', label: 'Cut into equal parts' }]} />
        {mode === 'pages' ? (
          <>
            <Field label="Pages" hint={`For example 1-3, 5. Or tap the pages. ${plural(chosen.length, 'page')} chosen.`} error={problem}><input className={inputClass} value={ranges} onChange={e => setRanges(e.target.value)} /></Field>
            <Choice label="Save as" value={output} onChange={setOutput} options={[{ value: 'one', label: 'One PDF', hint: 'Downloads, and is added to your files' }, { value: 'zip', label: 'One PDF per page', hint: 'Downloads as a ZIP file' }]} />
          </>
        ) : (
          <Field label="Pages in each part" hint={stepOk ? `Makes ${plural(Math.ceil(pages / step), 'PDF')} in a ZIP file.` : undefined} error={stepOk ? null : `Enter a number from 1 to ${Math.max(1, pages - 1)}.`}><input inputMode="numeric" className={inputClass} value={every} onChange={e => setEvery(e.target.value)} /></Field>
        )}
        <Button look="primary" className="w-full" disabled={task.busy || (mode === 'pages' ? !!problem : !stepOk)} onClick={run}>{mode === 'pages' && output === 'one' ? 'Extract pages' : 'Split and download'}</Button>
        {task.view}
        {made && <Note kind="good">{made}</Note>}
      </aside>
    </div>
  );
}
