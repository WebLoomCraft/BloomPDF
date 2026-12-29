import { useEffect, useState } from 'react';
import { ArrowDown, ArrowUp, Copy, Download, X } from 'lucide-react';
import { Button, Choice, DropArea, Field, IconButton, Note, inputClass, useTask } from '../components/ui';
import type { Opened } from '../components/pdf';
import { UploadArea } from '../components/UploadArea';
import { latest } from '../lib/backend';
import { describePages, formatBytes, parseRanges, plural, saveBlob, stem } from '../lib/format';
import { runOp, UserError } from '../lib/ops';
import { normalizeImage, pageText, pagesToFiles, pagesToJpeg, drawPage } from '../lib/render';
import { useStore } from '../lib/store';
import type { StampOptions } from '../lib/types';

const side = 'h-fit space-y-4 rounded-lg border border-line bg-white p-4 sm:p-5';

export function MergeTool() {
  const { docs, getBlob, createDoc } = useStore();
  const [order, setOrder] = useState<string[]>([]);
  const [name, setName] = useState('Merged');
  const task = useTask();
  const chosen = order.map(id => docs.find(d => d.id === id)).filter(d => d !== undefined);
  const rest = docs.filter(d => !order.includes(d.id));
  const move = (i: number, by: number) => setOrder(o => { const a = chosen.map(d => d.id); [a[i], a[i + by]] = [a[i + by], a[i]]; return a.length ? a : o; });
  const run = () => task.run('Merging', async report => {
    const blobs = [];
    for (const [i, d] of chosen.entries()) { report(`Reading ${d.name}`, i / chosen.length); blobs.push(await getBlob(d.id, latest(d).n)); }
    report('Merging', null);
    const out = await runOp('merge', blobs);
    await createDoc(`${name.trim() || 'Merged'}.pdf`, out, { action: 'Merged', detail: chosen.map(d => d.name).join(' + ') });
    setOrder([]);
  }).then(ok => { if (ok) location.hash = '#/'; });
  return (
    <div className="grid gap-5 lg:grid-cols-[1fr_18rem]">
      <div className="space-y-4">
        <UploadArea compact title="Add PDFs to merge" onUploaded={ds => setOrder(o => [...o, ...ds.map(d => d.id)])} />
        {chosen.length > 0 && (
          <ol className="divide-y divide-line rounded-lg border border-line bg-white">
            {chosen.map((d, i) => (
              <li key={d.id} className="flex items-center gap-2 px-3 py-2">
                <span className="w-6 text-center text-sm font-semibold tabular-nums">{i + 1}</span>
                <span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium">{d.name}</span><span className="text-sm text-muted">Version {latest(d).n}, {formatBytes(latest(d).size)}</span></span>
                <IconButton label={`Move ${d.name} up`} disabled={i === 0} onClick={() => move(i, -1)}><ArrowUp className="size-4" /></IconButton>
                <IconButton label={`Move ${d.name} down`} disabled={i === chosen.length - 1} onClick={() => move(i, 1)}><ArrowDown className="size-4" /></IconButton>
                <IconButton label={`Leave out ${d.name}`} onClick={() => setOrder(o => o.filter(x => x !== d.id))}><X className="size-4" /></IconButton>
              </li>
            ))}
          </ol>
        )}
        {rest.length > 0 && (
          <div>
            <h3 className="mb-2 text-sm font-semibold">Your other files</h3>
            <div className="flex flex-wrap gap-2">{rest.map(d => <Button key={d.id} onClick={() => setOrder(o => [...o, d.id])}>Add <span className="max-w-52 truncate">{d.name}</span></Button>)}</div>
          </div>
        )}
      </div>
      <aside className={side}>
        <Field label="Name of the merged file"><input className={inputClass} value={name} onChange={e => setName(e.target.value)} /></Field>
        <Button look="primary" className="w-full" disabled={chosen.length < 2 || task.busy} onClick={run}>{chosen.length < 2 ? 'Add at least 2 files' : `Merge ${chosen.length} files`}</Button>
        {task.view}
        <p className="text-sm text-muted">Files join in the order shown. Filled form fields become fixed text.</p>
      </aside>
    </div>
  );
}

const PRESETS = [
  { value: 'high', label: 'High print, 200 DPI', hint: 'For printing and faxing', dpi: 200, quality: 0.82 },
  { value: 'balanced', label: 'Balanced billing packet, 150 DPI', hint: 'Good for most claims', dpi: 150, quality: 0.7 },
  { value: 'compact', label: 'Compact portal upload, 100 DPI', hint: 'Smallest; fine print may blur', dpi: 100, quality: 0.6 },
];

export function CompressTool({ doc, blob, pdf, pages }: Opened) {
  const { saveVersion } = useStore();
  const [preset, setPreset] = useState('balanced');
  const [result, setResult] = useState<{ before: number; after: number; kept: boolean; saved: boolean } | null>(null);
  const task = useTask();
  const run = () => task.run('Compressing', async report => {
    setResult(null);
    const { dpi, quality, label } = PRESETS.find(p => p.value === preset)!;
    // Try a loss-free clean-up first, and only use pictures when they are actually smaller.
    const tidy = await runOp('tidy', blob);
    const images = await pagesToJpeg(pdf, Array.from({ length: pages }, (_, i) => i), { dpi, quality }, (n, of) => report(`Compressing page ${n} of ${of}`, n / of));
    report('Building the file', null);
    const flat = await runOp('fromPageImages', images.map(i => i.image));
    const kept = tidy.size <= flat.size;
    const best = kept ? tidy : flat;
    const saved = best.size < blob.size;
    if (saved) await saveVersion(doc.id, best, { action: 'Compressed', detail: `${label}: ${formatBytes(blob.size)} to ${formatBytes(best.size)}` }, f => report('Saving', f));
    setResult({ before: blob.size, after: best.size, kept, saved });
  });
  // After saving, this tool reopens with the new version, so the outcome is read from the history.
  const last = latest(doc);
  return (
    <div className="mx-auto max-w-xl space-y-4">
      <div className={side}>
        <Choice label="Quality" value={preset} onChange={setPreset} options={PRESETS} />
        <p className="text-sm text-muted">Pages become pictures when that makes the file smaller, and their text can no longer be searched or selected.</p>
        <Button look="primary" className="w-full" disabled={task.busy} onClick={run}>Compress {formatBytes(blob.size)} file</Button>
        {task.view}
      </div>
      {result && !result.saved && <Note>This file is already smaller than this setting can make it, so no new version was saved.</Note>}
      {!result && last.action === 'Compressed' && <Note kind="good">{last.detail}.</Note>}
    </div>
  );
}

const POSITIONS = [['bottom-center', 'Bottom center'], ['bottom-right', 'Bottom right'], ['bottom-left', 'Bottom left'], ['top-center', 'Top center'], ['top-right', 'Top right'], ['top-left', 'Top left']];

export function StampTool({ doc, blob, pdf }: Opened) {
  const { saveVersion } = useStore();
  const [kind, setKind] = useState<StampOptions['kind']>('numbers');
  const [numbers, setNumbers] = useState('Page {n} of {total}');
  const [position, setPosition] = useState('bottom-center');
  const [header, setHeader] = useState('');
  const [footer, setFooter] = useState('Confidential: contains patient information');
  const [mark, setMark] = useState('COPY');
  const [color, setColor] = useState('#a92a1d');
  const [strength, setStrength] = useState(15);
  const task = useTask();
  const options: StampOptions = kind === 'numbers' ? { kind, text: numbers, position } : kind === 'headerFooter' ? { kind, header, footer } : { kind, text: mark, color, opacity: strength / 100 };
  const empty = kind === 'numbers' ? !numbers.trim() : kind === 'headerFooter' ? !header.trim() && !footer.trim() : !mark.trim();
  const run = () => task.run('Adding to every page', async report => {
    const out = await runOp('stamp', blob, options);
    const change = kind === 'numbers' ? { action: 'Added page numbers', detail: numbers } : kind === 'headerFooter' ? { action: 'Added header or footer', detail: [header, footer].filter(Boolean).join(' / ') } : { action: 'Added watermark', detail: mark };
    await saveVersion(doc.id, out, change, f => report('Saving', f));
  });
  return (
    <div className="grid gap-5 md:grid-cols-[1fr_20rem]">
      <div className="order-2 md:order-1"><FirstPage pdf={pdf} /></div>
      <aside className={`${side} order-1 md:order-2`}>
        <Choice label="Add to every page" value={kind} onChange={setKind} options={[{ value: 'numbers', label: 'Page numbers' }, { value: 'headerFooter', label: 'Header or footer' }, { value: 'watermark', label: 'Watermark' }]} />
        {kind === 'numbers' && <>
          <Field label="Wording" hint="{n} is the page, {total} is the number of pages"><input className={inputClass} value={numbers} onChange={e => setNumbers(e.target.value)} /></Field>
          <Field label="Position"><select className={inputClass} value={position} onChange={e => setPosition(e.target.value)}>{POSITIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Field>
        </>}
        {kind === 'headerFooter' && <>
          <Field label="Header"><input className={inputClass} value={header} onChange={e => setHeader(e.target.value)} /></Field>
          <Field label="Footer"><input className={inputClass} value={footer} onChange={e => setFooter(e.target.value)} /></Field>
        </>}
        {kind === 'watermark' && <>
          <Field label="Wording"><input className={inputClass} value={mark} onChange={e => setMark(e.target.value)} list="marks" /></Field>
          <datalist id="marks">{['COPY', 'CONFIDENTIAL', 'DRAFT', 'VOID'].map(m => <option key={m} value={m} />)}</datalist>
          <Field label="Color"><select className={inputClass} value={color} onChange={e => setColor(e.target.value)}><option value="#a92a1d">Red</option><option value="#0f4c5c">Teal</option><option value="#4b5563">Gray</option></select></Field>
          <Field label={`Strength: ${strength}%`}><input type="range" min={5} max={60} step={5} value={strength} onChange={e => setStrength(Number(e.target.value))} className="w-full accent-brand" /></Field>
        </>}
        <Button look="primary" className="w-full" disabled={empty || task.busy} onClick={run}>Save as new version</Button>
        {task.view}
      </aside>
    </div>
  );
}

function FirstPage({ pdf }: { pdf: Opened['pdf'] }) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    const canvas = document.createElement('canvas');
    const job = drawPage(pdf, 0, canvas, w => 1000 / w);
    job.done.then(s => { if (s) setSrc(canvas.toDataURL('image/jpeg', 0.85)); }, () => {});
    return () => job.cancel();
  }, [pdf]);
  return <figure className="mx-auto max-w-xl">{src ? <img src={src} alt="First page" className="w-full border border-line bg-white shadow-sm" /> : <div className="aspect-[8.5/11] border border-line bg-white" />}<figcaption className="mt-2 text-center text-sm text-muted">First page, current version</figcaption></figure>;
}

export function FlattenTool({ doc, blob, pdf }: Opened) {
  const { saveVersion } = useStore();
  const [info, setInfo] = useState<Awaited<ReturnType<typeof look>> | null>(null);
  const task = useTask();
  const look = async () => runOp('inspect', blob);
  useEffect(() => { void task.run('Reading the file', async () => setInfo(await look())); /* once per version */ }, [blob]); // eslint-disable-line react-hooks/exhaustive-deps
  const run = () => task.run('Flattening', async report => {
    const r = await runOp('flatten', blob);
    const parts = [r.fields && plural(r.fields, 'form field'), r.comments && plural(r.comments, 'comment')].filter(Boolean).join(' and ');
    await saveVersion(doc.id, r.bytes, { action: parts ? 'Flattened' : 'Removed file details', detail: parts ? `${parts} made permanent` : 'Author, dates and other hidden details' }, f => report('Saving', f));
  });
  const row = (k: string, v: string) => <div className="flex justify-between gap-4 py-2"><dt className="text-muted">{k}</dt><dd className="min-w-0 truncate text-right font-medium">{v}</dd></div>;
  return (
    <div className="grid gap-5 md:grid-cols-[1fr_20rem]">
      <div className="order-2 md:order-1"><FirstPage pdf={pdf} /></div>
      <aside className={`${side} order-1 md:order-2`}>
        {info && <dl className="divide-y divide-line text-sm">{row('Form fields', String(info.fields))}{row('Comments and stamps', String(info.comments))}{row('Title', info.title || 'None')}{row('Author', info.author || 'None')}{row('Made with', info.creator || 'None')}</dl>}
        <p className="text-sm text-muted">Flattening prints filled fields into the page so a payer or clearinghouse sees them exactly as they are. Title, author and other hidden details are removed, as they are on every save.</p>
        <Button look="primary" className="w-full" disabled={task.busy || !info} onClick={run}>{info && !info.fields && !info.comments ? 'Remove hidden details' : 'Flatten form'}</Button>
        {task.view}
      </aside>
    </div>
  );
}

export function LockTool({ doc, blob }: Opened) {
  const { notify } = useStore();
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  const task = useTask();
  const problem = password && password.length < 8 ? 'Use at least 8 characters.' : again && again !== password ? 'The two passwords are different.' : null;
  const run = () => task.run('Locking', async () => {
    const out = await runOp('lock', blob, password);
    saveBlob(out, `${stem(doc.name)} (locked).pdf`);
    notify('good', 'Locked copy downloaded.');
    setPassword('');
    setAgain('');
  });
  return (
    <form className={`${side} mx-auto max-w-md`} onSubmit={e => { e.preventDefault(); void run(); }}>
      <p className="text-sm leading-relaxed text-muted">Downloads a copy that asks for this password in any PDF reader (AES-256). Your files and history here stay unlocked, and the password is not saved. If it is lost, the copy cannot be opened.</p>
      <Field label="Password" error={problem}><input type="password" autoComplete="new-password" className={inputClass} value={password} onChange={e => setPassword(e.target.value)} /></Field>
      <Field label="Password again"><input type="password" autoComplete="new-password" className={inputClass} value={again} onChange={e => setAgain(e.target.value)} /></Field>
      <Button type="submit" look="primary" className="w-full" disabled={!!problem || !password || password !== again || task.busy}><Download className="size-4" aria-hidden /> Download locked copy</Button>
      {task.view}
    </form>
  );
}

export function ToImagesTool({ doc, pdf, pages }: Opened) {
  const [type, setType] = useState<'jpg' | 'png'>('jpg');
  const [dpi, setDpi] = useState('200');
  const [ranges, setRanges] = useState(pages === 1 ? '1' : `1-${pages}`);
  const task = useTask();
  let list: number[] = [];
  let problem: string | null = null;
  try { list = parseRanges(ranges, pages); } catch (e) { problem = (e as Error).message; }
  const run = () => task.run('Converting', async report => {
    const files = await pagesToFiles(pdf, list, type, Number(dpi), (n, of) => report(`Converting page ${n} of ${of}`, n / of));
    if (files.length === 1) return saveBlob(files[0].blob, `${stem(doc.name)} ${files[0].name}`);
    const { default: JSZip } = await import('jszip');
    const zip = new JSZip();
    files.forEach(f => zip.file(f.name, f.blob));
    saveBlob(await zip.generateAsync({ type: 'blob' }), `${stem(doc.name)} pages.zip`);
  });
  return (
    <div className={`${side} mx-auto max-w-md`}>
      <Choice label="Picture type" value={type} onChange={setType} options={[{ value: 'jpg', label: 'JPG', hint: 'Smaller files' }, { value: 'png', label: 'PNG', hint: 'Sharper text, larger files' }]} />
      <Field label="Sharpness"><select className={inputClass} value={dpi} onChange={e => setDpi(e.target.value)}><option value="100">100 DPI, screen</option><option value="200">200 DPI, fax and email</option><option value="300">300 DPI, print</option></select></Field>
      <Field label="Pages" error={problem}><input className={inputClass} value={ranges} onChange={e => setRanges(e.target.value)} /></Field>
      <Button look="primary" className="w-full" disabled={!!problem || task.busy} onClick={run}><Download className="size-4" aria-hidden /> Download {list.length === 1 ? 'picture' : `${list.length} pictures as ZIP`}</Button>
      {task.view}
    </div>
  );
}

export function FromImagesTool() {
  const { createDoc, notify } = useStore();
  const [images, setImages] = useState<{ id: number; name: string; blob: Blob; png: boolean; url: string }[]>([]);
  const [orientation, setOrientation] = useState<'auto' | 'portrait' | 'landscape'>('auto');
  const [margin, setMargin] = useState('24');
  const [name, setName] = useState('Scans');
  const task = useTask();
  const add = (files: File[]) => task.run('Reading pictures', async report => {
    for (const [i, f] of files.entries()) {
      report(`Reading ${f.name}`, i / files.length);
      try {
        const { blob, png } = await normalizeImage(f);
        setImages(all => [...all, { id: Math.random(), name: f.name, blob, png, url: URL.createObjectURL(blob) }]);
      } catch { notify('bad', `"${f.name}" could not be read as a picture. JPG, PNG, WebP and GIF work; iPhone HEIC photos usually need to be saved as JPG first.`); }
    }
  });
  const move = (i: number, by: number) => setImages(all => { const a = [...all]; [a[i], a[i + by]] = [a[i + by], a[i]]; return a; });
  const run = () => task.run('Building the PDF', async () => {
    if (!images.length) throw new UserError('Add a picture first.');
    const out = await runOp('imagesToPdf', await Promise.all(images.map(async i => ({ bytes: new Uint8Array(await i.blob.arrayBuffer()), png: i.png }))), { orientation, margin: Number(margin) });
    await createDoc(`${name.trim() || 'Scans'}.pdf`, out, { action: 'Made from pictures', detail: plural(images.length, 'picture') });
    images.forEach(i => URL.revokeObjectURL(i.url));
  }).then(ok => { if (ok) location.hash = '#/'; });
  return (
    <div className="grid gap-5 lg:grid-cols-[1fr_18rem]">
      <div className="space-y-4">
        <DropArea compact accept="image/*" title="Add pictures" hint="JPG, PNG or WebP, in page order" onFiles={add} />
        <ol className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
          {images.map((im, i) => (
            <li key={im.id} className="rounded-lg border border-line bg-white p-2">
              <img src={im.url} alt="" className="aspect-square w-full object-contain" />
              <p className="mt-1 truncate text-sm">{i + 1}. {im.name}</p>
              <div className="flex justify-center">
                <IconButton label={`Move ${im.name} earlier`} className="size-8" disabled={i === 0} onClick={() => move(i, -1)}><ArrowUp className="size-4 -rotate-90" /></IconButton>
                <IconButton label={`Move ${im.name} later`} className="size-8" disabled={i === images.length - 1} onClick={() => move(i, 1)}><ArrowDown className="size-4 -rotate-90" /></IconButton>
                <IconButton label={`Remove ${im.name}`} className="size-8" onClick={() => { URL.revokeObjectURL(im.url); setImages(a => a.filter(x => x.id !== im.id)); }}><X className="size-4" /></IconButton>
              </div>
            </li>
          ))}
        </ol>
      </div>
      <aside className={side}>
        <Field label="Page direction"><select className={inputClass} value={orientation} onChange={e => setOrientation(e.target.value as typeof orientation)}><option value="auto">Match each picture</option><option value="portrait">Portrait</option><option value="landscape">Landscape</option></select></Field>
        <Field label="Margin"><select className={inputClass} value={margin} onChange={e => setMargin(e.target.value)}><option value="0">None</option><option value="24">Small</option><option value="54">Wide</option></select></Field>
        <Field label="File name"><input className={inputClass} value={name} onChange={e => setName(e.target.value)} /></Field>
        <Button look="primary" className="w-full" disabled={!images.length || task.busy} onClick={run}>Make PDF</Button>
        {task.view}
        <p className="text-sm text-muted">Pages are US Letter size.</p>
      </aside>
    </div>
  );
}

export function TextTool({ doc, pdf, pages }: Opened) {
  const { notify } = useStore();
  const [text, setText] = useState<string | null>(null);
  const [ranges, setRanges] = useState(pages === 1 ? '1' : `1-${pages}`);
  const task = useTask();
  let list: number[] = [];
  let problem: string | null = null;
  try { list = parseRanges(ranges, pages); } catch (e) { problem = (e as Error).message; }
  const heading = (i: number) => (list.length > 1 ? `Page ${i + 1}\n\n` : '');

  const read = () => task.run('Reading text', async report => {
    const out: string[] = [];
    for (const [n, i] of list.entries()) { out.push(heading(i) + (await pageText(pdf, i))); report('Reading text', (n + 1) / list.length); }
    if (!out.some(t => t.replace(/^Page \d+\s*/, '').trim())) throw new UserError('These pages hold no text, which usually means they were scanned. Use "Read scanned pages".');
    setText(out.join('\n\n'));
  });
  const ocr = () => task.run('Starting the scanner reader', async report => {
    const { createWorker } = await import('tesseract.js');
    const at = (f: string) => new URL(`vendor/ocr/${f}`, document.baseURI).href;
    if (!(await fetch(at('worker.min.js'), { method: 'HEAD' }).then(r => r.ok && /javascript/.test(r.headers.get('content-type') ?? ''), () => false))) {
      throw new UserError('Reading scans needs the files in the "vendor" folder of the build, and this site was published without them. Publish the whole dist folder.');
    }
    let page = 0;
    const worker = await createWorker('eng', 1, {
      workerPath: at('worker.min.js'), corePath: at('tesseract-core-simd-lstm.wasm.js'), langPath: at('').replace(/\/$/, ''),
      workerBlobURL: false, cacheMethod: 'none',
      logger: m => { if (m.status === 'recognizing text') report(`Reading page ${page + 1} of ${list.length}`, (page + m.progress) / list.length); },
    });
    try {
      const out: string[] = [];
      const canvas = document.createElement('canvas');
      for (const i of list) {
        await drawPage(pdf, i, canvas, () => 300 / 72).done;
        const { data } = await worker.recognize(canvas);
        out.push(heading(i) + data.text.trim());
        page++;
        setText(out.join('\n\n'));
      }
    } finally { await worker.terminate(); }
  });
  return (
    <div className="grid gap-5 lg:grid-cols-[20rem_1fr]">
      <aside className={side}>
        <Field label="Pages" error={problem} hint={problem ? undefined : `Pages ${describePages(list)}`}><input className={inputClass} value={ranges} onChange={e => setRanges(e.target.value)} /></Field>
        <Button look="primary" className="w-full" disabled={!!problem || task.busy} onClick={read}>Copy out the text</Button>
        <Button className="w-full" disabled={!!problem || task.busy} onClick={ocr}>Read scanned pages (OCR)</Button>
        {task.view}
        <p className="text-sm text-muted">OCR reads English and takes several seconds a page. Turn sideways scans upright in Organize pages first. Check amounts and ID numbers against the page.</p>
      </aside>
      <div className="space-y-3">
        <textarea aria-label="Text from the PDF" readOnly value={text ?? ''} placeholder="The text appears here." className="h-[28rem] w-full rounded-lg border border-line bg-white p-4 text-sm leading-relaxed" />
        {text !== null && <div className="flex gap-2">
          <Button onClick={() => navigator.clipboard.writeText(text).then(() => notify('good', 'Text copied.'), () => notify('bad', 'The browser did not allow copying. Select the text and copy it yourself.'))}><Copy className="size-4" aria-hidden /> Copy</Button>
          <Button onClick={() => saveBlob(new Blob([text], { type: 'text/plain' }), `${stem(doc.name)}.txt`)}><Download className="size-4" aria-hidden /> Download as text</Button>
        </div>}
      </div>
    </div>
  );
}
