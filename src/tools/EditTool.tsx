import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as RPointerEvent } from 'react';
import { Calendar, Check, Eraser, Highlighter, MousePointer2, Pencil, Save, Signature, Trash2, Type, Undo2, X } from 'lucide-react';
import { Button, Field, Modal, Note, inputClass, useTask } from '../components/ui';
import { Stage, type Opened, type StageSize } from '../components/pdf';
import { describePages, plural, uid } from '../lib/format';
import { runOp } from '../lib/ops';
import { TEXT_FONT, isPrintable, measureText, textToImage } from '../lib/render';
import { useStore } from '../lib/store';
import type { Mark, MarkKind } from '../lib/types';

type Tool = 'select' | 'text' | 'date' | 'check' | 'cross' | 'highlight' | 'cover' | 'ink' | 'image';
type TextMark = Extract<Mark, { kind: 'text' }>;

const TOOLS: { id: Tool; label: string; icon: typeof Type; help: string }[] = [
  { id: 'select', label: 'Select', icon: MousePointer2, help: 'Tap a mark to move, resize or delete it. Drag the page to scroll.' },
  { id: 'text', label: 'Text', icon: Type, help: 'Tap where the text should start, then type.' },
  { id: 'date', label: 'Date', icon: Calendar, help: "Tap to place today's date. You can change it like any text." },
  { id: 'check', label: 'Check', icon: Check, help: 'Tap a box to check it.' },
  { id: 'cross', label: 'X mark', icon: X, help: 'Tap a box to put an X in it, as CMS-1500 forms expect.' },
  { id: 'highlight', label: 'Highlight', icon: Highlighter, help: 'Drag across the text to highlight.' },
  { id: 'ink', label: 'Draw', icon: Pencil, help: 'Draw with your finger, pen or mouse.' },
  { id: 'image', label: 'Signature', icon: Signature, help: 'Tap where the signature should go.' },
  { id: 'cover', label: 'White-out', icon: Eraser, help: 'Drag over an area to cover it with white, then type over it.' },
];
const INKS = [['#111827', 'Black'], ['#1d4ed8', 'Blue'], ['#a92a1d', 'Red'], ['#0b6b55', 'Green']] as const;
const HIGHLIGHTS = [['#fff176', 'Yellow'], ['#a5f3c4', 'Green'], ['#ffc9de', 'Pink'], ['#b9e3ff', 'Blue']] as const;
const NAMES: Record<MarkKind, string> = { text: 'text box', check: 'check mark', cross: 'X mark', highlight: 'highlight', cover: 'white-out', ink: 'drawing', image: 'signature' };

function describe(marks: Mark[]) {
  const counts = new Map<string, number>();
  for (const m of marks) counts.set(NAMES[m.kind], (counts.get(NAMES[m.kind]) ?? 0) + 1);
  const pages = describePages(marks.map(m => m.page));
  const list = [...counts].map(([name, n]) => (name.endsWith('x') && n > 1 ? `${n} ${name}es` : plural(n, name))).join(', ');
  return `${list} on page${/[-,]/.test(pages) ? 's' : ''} ${pages}`;
}

export default function EditTool({ doc, blob, pdf, pages }: Opened) {
  const { saveVersion, setDirty } = useStore();
  const [index, setIndex] = useState(0);
  const [tool, setTool] = useState<Tool>('text');
  const [marks, setMarks] = useState<Mark[]>([]);
  const [past, setPast] = useState<Mark[][]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [typing, setTyping] = useState<string | null>(null);
  const [ink, setInk] = useState<string>(INKS[0][0]);
  const [tint, setTint] = useState<string>(HIGHLIGHTS[0][0]);
  const [size, setSize] = useState(12);
  const [signature, setSignature] = useState<{ image: string; ratio: number } | null>(null);
  const [signing, setSigning] = useState(false);
  const task = useTask();

  useEffect(() => { setDirty(marks.length ? `${plural(marks.length, 'mark')} not saved yet` : null); return () => setDirty(null); }, [marks.length, setDirty]);

  /** Records the current marks for undo, then applies the change. */
  const change = useCallback((fn: (m: Mark[]) => Mark[]) => { setMarks(m => { setPast(p => [...p.slice(-49), m]); return fn(m); }); }, []);
  const update = (id: string, patch: Partial<Mark>) => setMarks(all => all.map(m => (m.id === id ? ({ ...m, ...patch } as Mark) : m)));
  const undo = useCallback(() => {
    setPast(p => { if (p.length) setMarks(p[p.length - 1]); return p.slice(0, -1); });
    setSelected(null);
    setTyping(null);
  }, []);
  const remove = useCallback((id: string) => { change(all => all.filter(m => m.id !== id)); setSelected(null); setTyping(null); }, [change]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest('input, textarea, select, dialog')) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); undo(); }
      if ((e.key === 'Delete' || e.key === 'Backspace') && selected) { e.preventDefault(); remove(selected); }
      if (e.key === 'Escape') setSelected(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selected, undo, remove]);

  const pick = (t: Tool) => {
    setTool(t);
    setSelected(null);
    setTyping(null);
    if (t === 'image' && !signature) setSigning(true);
  };

  const finishTyping = (id: string) => {
    setTyping(null);
    setMarks(all => all.filter(m => m.id !== id || m.kind !== 'text' || m.text.trim() !== ''));
  };

  const save = () => task.run('Saving your changes', async report => {
    const final = marks.filter(m => m.kind !== 'text' || m.text.trim()).map((m): Mark => {
      if (m.kind !== 'text' || isPrintable(m.text)) return m;
      return { ...m, kind: 'image', ...textToImage(m.text, m.size, m.color) };
    });
    const out = await runOp('applyMarks', blob, final);
    await saveVersion(doc.id, out, { action: 'Edited', detail: describe(marks) }, f => report('Saving your changes', f));
  });

  const chosen = marks.find(m => m.id === selected);
  const help = TOOLS.find(t => t.id === tool)!.help;
  const marked = useMemo(() => new Set(marks.map(m => m.page)), [marks]);
  const setColor = (c: string, list: 'ink' | 'tint') => {
    if (list === 'ink') setInk(c); else setTint(c);
    if (chosen && chosen.kind !== 'image' && chosen.kind !== 'cover' && (chosen.kind === 'highlight') === (list === 'tint')) change(all => all.map(m => (m.id === chosen.id ? { ...m, color: c } : m)));
  };
  const resizeText = (s: number) => {
    setSize(s);
    if (chosen?.kind === 'text') change(all => all.map(m => (m.id === chosen.id ? { ...m, size: s, ...measureText((m as TextMark).text, s) } : m)));
  };
  const palette = tool === 'highlight' || chosen?.kind === 'highlight' ? 'tint' : 'ink';

  return (
    <div className="grid gap-5 lg:grid-cols-[1fr_17rem]">
      <div className="min-w-0">
        <div role="toolbar" aria-label="Editing tools" className="sticky top-0 z-20 -mx-4 mb-3 flex gap-1 overflow-x-auto border-b border-line bg-page px-4 py-2 sm:mx-0 sm:flex-wrap sm:rounded-lg sm:border sm:bg-white sm:px-2">
          {TOOLS.map(({ id, label, icon: Icon }) => (
            <button key={id} type="button" aria-pressed={tool === id} onClick={() => pick(id)}
              className={`flex min-w-16 shrink-0 flex-col items-center gap-1 rounded-md px-2 py-1.5 text-xs font-medium ${tool === id ? 'bg-brand text-white' : 'text-ink hover:bg-wash'}`}>
              <Icon className="size-5" strokeWidth={1.8} aria-hidden />{label}
            </button>
          ))}
        </div>
        <p className="mb-3 text-sm text-muted">{help}</p>
        <Stage pdf={pdf} pages={pages} index={index} marked={marked} onIndex={i => { setIndex(i); setSelected(null); setTyping(null); }}>
          {stage => <Layer {...{ stage, index, tool, marks, change, update, selected, setSelected, typing, setTyping, finishTyping, remove, ink, tint, size, signature, askSignature: () => setSigning(true), checkpoint: () => setPast(p => [...p.slice(-49), marks]) }} />}
        </Stage>
        {(marks.length > 0 || past.length > 0) && (
          <div className="sticky bottom-0 z-20 -mx-4 mt-3 space-y-2 border-t border-line bg-white px-4 py-3 lg:hidden">
            {task.view}
            <div className="flex gap-2">
              <Button disabled={!past.length || task.busy} onClick={undo}><Undo2 className="size-4" aria-hidden /> Undo</Button>
              <Button look="primary" className="flex-1" disabled={!marks.length || task.busy} onClick={save}><Save className="size-4" aria-hidden /> Save as new version</Button>
            </div>
          </div>
        )}
      </div>

      <aside className="space-y-4 lg:sticky lg:top-4 lg:self-start">
        <div className="space-y-4 rounded-lg border border-line bg-white p-4">
          <div>
            <span className="text-sm font-semibold">{palette === 'tint' ? 'Highlight color' : 'Ink color'}</span>
            <div className="mt-1.5 flex gap-2">
              {(palette === 'tint' ? HIGHLIGHTS : INKS).map(([c, name]) => {
                const on = c === (palette === 'tint' ? (chosen?.kind === 'highlight' ? chosen.color : tint) : (chosen?.color ?? ink));
                return <button key={c} type="button" aria-label={name} title={name} aria-pressed={on} onClick={() => setColor(c, palette)} className={`size-9 rounded-full border-2 ${on ? 'border-ink ring-2 ring-white ring-inset' : 'border-line'}`} style={{ background: c }} />;
              })}
            </div>
          </div>
          <Field label="Text size">
            <select className={inputClass} value={chosen?.kind === 'text' ? chosen.size : size} onChange={e => resizeText(Number(e.target.value))}>
              {[7, 8, 9, 10, 11, 12, 14, 16, 18, 24, 32, 48].map(s => <option key={s} value={s}>{s} pt</option>)}
            </select>
          </Field>
          {signature && <div className="flex items-center gap-3"><img src={signature.image} alt="Your signature" className="h-12 max-w-32 border border-line bg-white object-contain p-1" /><Button onClick={() => setSigning(true)}>Redraw</Button></div>}
          <div className="flex gap-2 max-lg:hidden">
            <Button className="flex-1" disabled={!past.length || task.busy} onClick={undo}><Undo2 className="size-4" aria-hidden /> Undo</Button>
            <Button className="flex-1" disabled={!marks.length || task.busy} onClick={() => { change(() => []); setSelected(null); }}>Clear</Button>
          </div>
          <Button look="primary" className="w-full max-lg:hidden" disabled={!marks.length || task.busy} onClick={save}><Save className="size-4" aria-hidden /> Save as new version</Button>
          <div className="max-lg:hidden">{task.view ?? <p className="text-sm text-muted">{marks.length ? `${plural(marks.length, 'mark')} not saved yet.` : 'Nothing to save yet.'}</p>}</div>
        </div>
        {(tool === 'cover' || marks.some(m => m.kind === 'cover')) && <Note>White-out only hides what is underneath. The text can still be copied out of the file. To remove patient information, use <a className="font-semibold text-brand underline" href="#/redact">Redact</a>.</Note>}
      </aside>

      {signing && <SignaturePad onClose={() => { setSigning(false); if (!signature) setTool('select'); }} onDone={s => { setSignature(s); setSigning(false); setTool('image'); }} />}
    </div>
  );
}

interface LayerProps {
  stage: StageSize; index: number; tool: Tool; marks: Mark[];
  change: (fn: (m: Mark[]) => Mark[]) => void; update: (id: string, patch: Partial<Mark>) => void; checkpoint: () => void;
  selected: string | null; setSelected: (id: string | null) => void; typing: string | null; setTyping: (id: string | null) => void;
  finishTyping: (id: string) => void; remove: (id: string) => void;
  ink: string; tint: string; size: number; signature: { image: string; ratio: number } | null; askSignature: () => void;
}

function Layer({ stage: { w, h, k }, index, tool, marks, change, update, checkpoint, selected, setSelected, typing, setTyping, finishTyping, remove, ink, tint, size, signature, askSignature }: LayerProps) {
  const layer = useRef<HTMLDivElement>(null);
  const [draft, setDraft] = useState<{ from: [number, number]; to: [number, number]; points: [number, number][] } | null>(null);
  const drag = useRef<{ id: string; mode: 'move' | 'size'; x: number; y: number; start: Mark; moved: boolean } | null>(null);
  const drawing = tool === 'ink' || tool === 'highlight' || tool === 'cover';

  const at = (e: { clientX: number; clientY: number }): [number, number] => {
    const r = layer.current!.getBoundingClientRect();
    return [Math.min(w, Math.max(0, (e.clientX - r.left) / k)), Math.min(h, Math.max(0, (e.clientY - r.top) / k))];
  };
  const base = { page: index, pageW: w, color: ink, size };
  const add = (m: Mark) => change(all => [...all, m]);

  const wasTyping = useRef(false);
  const onDown = (e: RPointerEvent<HTMLDivElement>) => {
    wasTyping.current = typing !== null;
    if (e.button !== 0 || !drawing) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const p = at(e);
    setSelected(null);
    setDraft({ from: p, to: p, points: [p] });
  };
  const onMove = (e: RPointerEvent) => {
    if (!draft) return;
    const p = at(e);
    setDraft(d => d && { ...d, to: p, points: tool === 'ink' ? [...d.points, p] : d.points });
  };
  const onUp = () => {
    if (!draft) return;
    setDraft(null);
    const id = uid();
    if (tool === 'ink') {
      if (draft.points.length < 2) return;
      const [xs, ys] = [draft.points.map(p => p[0]), draft.points.map(p => p[1])];
      const [x, y] = [Math.min(...xs), Math.min(...ys)];
      add({ ...base, id, kind: 'ink', size: 1.6, x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y, points: draft.points.map(([px, py]) => [px - x, py - y]) });
      return;
    }
    const [x, y] = [Math.min(draft.from[0], draft.to[0]), Math.min(draft.from[1], draft.to[1])];
    const [bw, bh] = [Math.abs(draft.to[0] - draft.from[0]), Math.abs(draft.to[1] - draft.from[1])];
    if (bw > 3 && bh > 3) add({ ...base, id, kind: tool as 'highlight' | 'cover', color: tool === 'highlight' ? tint : '#ffffff', x, y, w: bw, h: bh });
  };

  // Placing happens on click rather than on press, so scrolling the page on a phone does not drop marks.
  const onClick = (e: React.MouseEvent) => {
    if (drawing || e.target !== layer.current) return;
    if (wasTyping.current) { setSelected(null); return; } // this click only finished the text being typed
    if (tool === 'select') { setSelected(null); return; }
    const [x, y] = at(e);
    const id = uid();
    if (tool === 'text' || tool === 'date') {
      const text = tool === 'date' ? new Date().toLocaleDateString('en-US', { month: '2-digit', day: '2-digit', year: 'numeric' }) : '';
      add({ ...base, id, kind: 'text', text, x, y: Math.max(0, y - size * 0.6), ...measureText(text, size) });
      setSelected(id);
      if (tool === 'text') setTyping(id);
    } else if (tool === 'check' || tool === 'cross') {
      const s = Math.max(9, size);
      add({ ...base, id, kind: tool, x: x - s / 2, y: y - s / 2, w: s, h: s });
    } else if (tool === 'image') {
      if (!signature) { askSignature(); return; }
      const sw = Math.min(150, w * 0.4);
      const sh = sw * signature.ratio;
      add({ ...base, id, kind: 'image', image: signature.image, x: Math.min(x, w - sw), y: Math.max(0, y - sh / 2), w: sw, h: sh });
      setSelected(id);
    }
  };

  const grab = (e: RPointerEvent, m: Mark, mode: 'move' | 'size') => {
    if (drawing || typing === m.id || e.button !== 0) return;
    e.stopPropagation();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    drag.current = { id: m.id, mode, x: e.clientX, y: e.clientY, start: m, moved: false };
    setSelected(m.id);
  };
  const pull = (e: RPointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const [dx, dy] = [(e.clientX - d.x) / k, (e.clientY - d.y) / k];
    if (!d.moved) {
      if (Math.hypot(dx, dy) * k < 4) return;
      d.moved = true;
      checkpoint();
    }
    const s = d.start;
    if (d.mode === 'move') update(d.id, { x: Math.min(w - 4, Math.max(4 - s.w, s.x + dx)), y: Math.min(h - 4, Math.max(4 - s.h, s.y + dy)) });
    else if (s.kind === 'highlight' || s.kind === 'cover') update(d.id, { w: Math.max(6, s.w + dx), h: Math.max(6, s.h + dy) });
    else { const f = Math.max(0.2, (s.w + dx) / s.w); update(d.id, { w: s.w * f, h: s.h * f }); }
  };
  const drop = () => { drag.current = null; };

  return (
    <div ref={layer} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={() => setDraft(null)} onClick={onClick}
      className={`absolute inset-0 select-none ${drawing ? 'touch-none cursor-crosshair' : tool === 'select' ? '' : tool === 'text' ? 'cursor-text' : 'cursor-copy'}`}>
      {marks.filter(m => m.page === index).map(m => {
        const on = selected === m.id;
        const editing = typing === m.id;
        return (
          <div key={m.id} data-mark={m.kind} onPointerDown={e => grab(e, m, 'move')} onPointerMove={pull} onPointerUp={drop} onPointerCancel={drop}
            onDoubleClick={() => { if (m.kind === 'text' && !drawing) { setTyping(m.id); setSelected(m.id); } }}
            className={`absolute ${drawing ? 'pointer-events-none' : editing ? '' : 'cursor-move touch-none'} ${on ? 'outline-2 outline-offset-2 outline-brand' : ''}`}
            style={{ left: m.x * k, top: m.y * k, width: m.w * k, height: m.h * k, minWidth: 6, ...(m.kind === 'highlight' && { background: m.color, mixBlendMode: 'multiply' as const }), ...(m.kind === 'cover' && { background: '#fff', boxShadow: '0 0 0 1px #a9bfc3' }) }}>
            {m.kind === 'text' && <TextBox mark={m} k={k} editing={editing} onText={text => update(m.id, { text, ...measureText(text, m.size) } as Partial<Mark>)} onDone={() => finishTyping(m.id)} />}
            {(m.kind === 'check' || m.kind === 'cross') && (
              <svg viewBox="0 0 100 100" className="size-full overflow-visible" fill="none" stroke={m.color} strokeWidth={11} strokeLinecap="round"><path d={m.kind === 'check' ? 'M10 55 38 85 90 15' : 'M12 12 88 88M88 12 12 88'} /></svg>
            )}
            {m.kind === 'ink' && (
              <svg viewBox={`0 0 ${m.w || 1} ${m.h || 1}`} preserveAspectRatio="none" className="size-full overflow-visible" fill="none" stroke={m.color} strokeWidth={m.size} strokeLinecap="round" strokeLinejoin="round"><polyline points={m.points.map(p => p.join(',')).join(' ')} /></svg>
            )}
            {m.kind === 'image' && <img src={m.image} alt="Signature" draggable={false} className="size-full" />}
            {on && !editing && (
              <>
                <div className={`absolute left-0 flex overflow-hidden rounded-md bg-ink text-white shadow-lg ${m.y * k > 52 ? '-top-12' : 'top-[calc(100%+0.6rem)]'}`} style={{ transform: m.x * k > w * k - 130 ? `translateX(calc(${m.w * k}px - 100%))` : undefined }} onPointerDown={e => e.stopPropagation()} onDoubleClick={e => e.stopPropagation()}>
                  {m.kind === 'text' && <button type="button" className="flex min-h-9 items-center gap-1.5 px-3 text-sm hover:bg-white/15" onClick={() => setTyping(m.id)}><Pencil className="size-4" aria-hidden /> Edit</button>}
                  <button type="button" className="flex min-h-9 items-center gap-1.5 px-3 text-sm hover:bg-white/15" onClick={() => remove(m.id)}><Trash2 className="size-4" aria-hidden /> Delete</button>
                </div>
                {m.kind !== 'text' && m.kind !== 'ink' && <span onPointerDown={e => grab(e, m, 'size')} onPointerMove={pull} onPointerUp={drop} className="absolute -bottom-3 -right-3 flex size-7 cursor-nwse-resize touch-none items-center justify-center"><span className="size-3.5 rounded-full border-2 border-white bg-brand shadow" /></span>}
              </>
            )}
          </div>
        );
      })}
      {draft && tool !== 'ink' && <div className="absolute" style={{ left: Math.min(draft.from[0], draft.to[0]) * k, top: Math.min(draft.from[1], draft.to[1]) * k, width: Math.abs(draft.to[0] - draft.from[0]) * k, height: Math.abs(draft.to[1] - draft.from[1]) * k, background: tool === 'highlight' ? tint : '#fff', mixBlendMode: tool === 'highlight' ? 'multiply' : undefined, outline: '1px dashed #0f4c5c' }} />}
      {draft && tool === 'ink' && <svg className="pointer-events-none absolute inset-0 size-full" viewBox={`0 0 ${w} ${h}`} fill="none" stroke={ink} strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round"><polyline points={draft.points.map(p => p.join(',')).join(' ')} /></svg>}
    </div>
  );
}

function TextBox({ mark, k, editing, onText, onDone }: { mark: TextMark; k: number; editing: boolean; onText: (t: string) => void; onDone: () => void }) {
  const area = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { if (editing) { area.current?.focus(); area.current?.select(); } }, [editing]);
  const style = { fontFamily: TEXT_FONT, fontSize: mark.size * k, lineHeight: 1.2, color: mark.color, whiteSpace: 'pre' as const };
  if (!editing) return <div style={style}>{mark.text}</div>;
  return (
    <textarea ref={area} aria-label="Text" value={mark.text} rows={1} spellCheck={false} onChange={e => onText(e.target.value)} onBlur={() => setTimeout(onDone, 0)}
      onKeyDown={e => { if (e.key === 'Escape') { e.preventDefault(); area.current?.blur(); } }} onPointerDown={e => e.stopPropagation()}
      className="block resize-none overflow-hidden border-0 bg-white/70 p-0 outline-none"
      style={{ ...style, width: `calc(${mark.w * k}px + 1em)`, minWidth: '5em', height: Math.max(mark.h, mark.size * 1.2) * k }} />
  );
}

function SignaturePad({ onDone, onClose }: { onDone: (s: { image: string; ratio: number }) => void; onClose: () => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const last = useRef<[number, number] | null>(null);
  const [empty, setEmpty] = useState(true);
  const at = (e: RPointerEvent): [number, number] => {
    const r = canvas.current!.getBoundingClientRect();
    return [((e.clientX - r.left) / r.width) * 1200, ((e.clientY - r.top) / r.height) * 400];
  };
  const line = (to: [number, number]) => {
    const ctx = canvas.current!.getContext('2d')!;
    Object.assign(ctx, { lineWidth: 7, lineCap: 'round', lineJoin: 'round', strokeStyle: '#0b1f4d' });
    ctx.beginPath();
    ctx.moveTo(...last.current!);
    ctx.lineTo(...to);
    ctx.stroke();
    last.current = to;
  };
  const clear = () => { canvas.current!.getContext('2d')!.clearRect(0, 0, 1200, 400); setEmpty(true); };
  const done = () => {
    // Trim the empty space so the signature sits where it is placed.
    const src = canvas.current!;
    const { data } = src.getContext('2d')!.getImageData(0, 0, 1200, 400);
    let [x1, y1, x2, y2] = [1200, 400, 0, 0];
    for (let i = 3; i < data.length; i += 4) {
      if (!data[i]) continue;
      const [x, y] = [((i - 3) / 4) % 1200, Math.floor((i - 3) / 4 / 1200)];
      x1 = Math.min(x1, x); x2 = Math.max(x2, x); y1 = Math.min(y1, y); y2 = Math.max(y2, y);
    }
    const out = document.createElement('canvas');
    out.width = x2 - x1 + 1;
    out.height = y2 - y1 + 1;
    out.getContext('2d')!.drawImage(src, -x1, -y1);
    onDone({ image: out.toDataURL('image/png'), ratio: out.height / out.width });
  };
  return (
    <Modal title="Draw your signature or initials" onClose={onClose}>
      <canvas ref={canvas} width={1200} height={400} aria-label="Signature area" className="aspect-[3/1] w-full touch-none cursor-crosshair rounded-md border border-line bg-white"
        onPointerDown={e => { e.currentTarget.setPointerCapture(e.pointerId); last.current = at(e); line(at(e)); setEmpty(false); }}
        onPointerMove={e => { if (last.current) line(at(e)); }} onPointerUp={() => { last.current = null; }} />
      <p className="mt-2 text-sm text-muted">The signature is kept only while this page is open.</p>
      <div className="mt-4 flex justify-end gap-2">
        <Button onClick={clear} disabled={empty}>Clear</Button>
        <Button look="primary" onClick={done} disabled={empty}>Use signature</Button>
      </div>
    </Modal>
  );
}
