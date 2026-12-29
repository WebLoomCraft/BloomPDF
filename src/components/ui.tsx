import { useCallback, useEffect, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { CircleAlert, CircleCheck, FileUp, Info, X } from 'lucide-react';
import { explain } from '../lib/ops';

const cx = (...c: (string | false | undefined)[]) => c.filter(Boolean).join(' ');

const LOOK = {
  primary: 'bg-brand text-white hover:bg-brand-deep',
  secondary: 'border border-line bg-white text-ink hover:border-brand hover:text-brand',
  danger: 'bg-danger text-white hover:bg-[#8a2016]',
  quiet: 'text-brand hover:bg-wash',
};

export function Button({ look = 'secondary', className, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { look?: keyof typeof LOOK }) {
  return <button type="button" {...rest} className={cx('inline-flex min-h-10 items-center justify-center gap-2 rounded-md px-3.5 py-2 text-sm font-semibold transition-colors disabled:opacity-45 disabled:pointer-events-none', LOOK[look], className)} />;
}

export function IconButton({ label, className, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return <button type="button" aria-label={label} title={label} {...rest} className={cx('inline-flex size-10 shrink-0 items-center justify-center rounded-md text-muted transition-colors hover:bg-wash hover:text-ink disabled:opacity-35 disabled:pointer-events-none', className)} />;
}

export const inputClass = 'block w-full min-h-10 rounded-md border border-line bg-white px-3 py-2 text-base sm:text-sm text-ink placeholder:text-muted/70 focus:border-brand focus:outline-2 focus:outline-brand/30';

export function Field({ label, hint, error, children }: { label: string; hint?: string; error?: string | null; children: ReactNode }) {
  return (
    <label className="block">
      <span className="text-sm font-semibold">{label}</span>
      <span className="mt-1.5 block">{children}</span>
      {error ? <span className="mt-1 block text-sm text-danger">{error}</span> : hint && <span className="mt-1 block text-sm text-muted">{hint}</span>}
    </label>
  );
}

export function Choice<T extends string>({ label, value, onChange, options }: { label: string; value: T; onChange: (v: T) => void; options: { value: T; label: string; hint?: string }[] }) {
  return (
    <fieldset>
      <legend className="text-sm font-semibold">{label}</legend>
      <div className="mt-1.5 divide-y divide-line overflow-hidden rounded-md border border-line bg-white">
        {options.map(o => (
          <label key={o.value} className={cx('flex cursor-pointer items-start gap-2.5 px-3 py-2.5 text-sm', value === o.value && 'bg-wash')}>
            <input type="radio" className="mt-0.5 size-4 accent-brand" checked={value === o.value} onChange={() => onChange(o.value)} />
            <span><span className="font-medium">{o.label}</span>{o.hint && <span className="block text-muted">{o.hint}</span>}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

export function Check({ checked, onChange, children }: { checked: boolean; onChange: (v: boolean) => void; children: ReactNode }) {
  return (
    <label className="flex cursor-pointer items-start gap-2.5 text-sm">
      <input type="checkbox" className="mt-0.5 size-4 shrink-0 accent-brand" checked={checked} onChange={e => onChange(e.target.checked)} />
      <span>{children}</span>
    </label>
  );
}

export function Note({ kind = 'info', children, onClose }: { kind?: 'info' | 'good' | 'bad'; children: ReactNode; onClose?: () => void }) {
  const Icon = kind === 'good' ? CircleCheck : kind === 'bad' ? CircleAlert : Info;
  return (
    <div role={kind === 'bad' ? 'alert' : 'status'} className={cx('flex items-start gap-2.5 rounded-md border px-3.5 py-3 text-sm', kind === 'good' ? 'border-good/30 bg-[#e6f4ef] text-[#07493a]' : kind === 'bad' ? 'border-danger/30 bg-[#fcedea] text-[#7c1d13]' : 'border-line bg-wash')}>
      <Icon className="mt-0.5 size-4 shrink-0" aria-hidden />
      <div className="min-w-0 flex-1 leading-relaxed">{children}</div>
      {onClose && <button type="button" onClick={onClose} aria-label="Dismiss" className="-m-1.5 p-1.5"><X className="size-4" /></button>}
    </div>
  );
}

/** `value` from 0 to 1, or null when the length is not known. */
export function Progress({ label, value }: { label: string; value: number | null }) {
  return (
    <div role="status">
      <div className="mb-1.5 flex justify-between gap-3 text-sm"><span className="truncate">{label}</span>{value !== null && <span className="tabular-nums">{Math.round(value * 100)}%</span>}</div>
      <div className="h-1.5 overflow-hidden rounded-full bg-line">
        <div className={cx('h-full rounded-full bg-brand', value === null ? 'bar-unknown w-1/4' : 'transition-[width]')} style={value === null ? undefined : { width: `${value * 100}%` }} />
      </div>
    </div>
  );
}

export function DropArea({ onFiles, accept, multiple = true, title, hint, compact }: { onFiles: (files: File[]) => void; accept: string; multiple?: boolean; title: string; hint: string; compact?: boolean }) {
  const [over, setOver] = useState(false);
  const take = (list: FileList | null) => { if (list?.length) onFiles([...list]); };
  return (
    <label
      onDragOver={e => { e.preventDefault(); setOver(true); }}
      onDragLeave={() => setOver(false)}
      onDrop={e => { e.preventDefault(); setOver(false); take(e.dataTransfer.files); }}
      className={cx('flex cursor-pointer items-center gap-4 rounded-lg border-2 border-dashed bg-white transition-colors focus-within:border-brand hover:border-brand', compact ? 'p-4' : 'flex-col justify-center px-6 py-12 text-center sm:py-16', over ? 'border-brand bg-wash' : 'border-[#a9bfc3]')}
    >
      <FileUp className={cx('shrink-0 text-brand', compact ? 'size-6' : 'size-9')} strokeWidth={1.6} aria-hidden />
      <span>
        <span className={cx('block font-semibold', compact ? 'text-sm' : 'text-lg')}>{title}</span>
        <span className="mt-0.5 block text-sm text-muted">{hint}</span>
      </span>
      <input type="file" className="sr-only" accept={accept} multiple={multiple} onChange={e => { take(e.target.files); e.target.value = ''; }} />
    </label>
  );
}

export function Modal({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  return (
    <dialog ref={ref} onClose={onClose} aria-label={title} className={cx('w-[calc(100%-2rem)] rounded-lg bg-white p-5 text-ink shadow-xl sm:p-6', wide ? 'max-w-3xl' : 'max-w-lg')}>
      <div className="mb-3 flex items-start justify-between gap-4">
        <h2 className="text-lg font-bold">{title}</h2>
        <IconButton label="Close" className="-mr-2 -mt-2" onClick={() => ref.current?.close()}><X className="size-5" /></IconButton>
      </div>
      {children}
    </dialog>
  );
}

interface Question { title: string; body: ReactNode; yes: string; danger?: boolean }

export function useConfirm() {
  const [open, setOpen] = useState<(Question & { answer: (v: boolean) => void }) | null>(null);
  const ask = useCallback((q: Question) => new Promise<boolean>(answer => setOpen({ ...q, answer })), []);
  const end = (v: boolean) => { open?.answer(v); setOpen(null); };
  const dialog = open && (
    <Modal title={open.title} onClose={() => end(false)}>
      <div className="text-sm leading-relaxed text-muted">{open.body}</div>
      <div className="mt-5 flex flex-wrap justify-end gap-2">
        <Button onClick={() => end(false)}>Cancel</Button>
        <Button look={open.danger ? 'danger' : 'primary'} onClick={() => end(true)}>{open.yes}</Button>
      </div>
    </Modal>
  );
  return { ask, dialog };
}

/** Number of jobs in progress, so the app can ask before leaving one unfinished. */
export const work = { running: 0 };

/** Runs one job at a time and keeps its progress and error for display. Resolves to whether it succeeded. */
export function useTask() {
  const [state, setState] = useState<{ label: string; value: number | null } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = async (label: string, job: (report: (label: string, value: number | null) => void) => Promise<void>) => {
    setError(null);
    setState({ label, value: null });
    work.running++;
    try { await job((l, value) => setState({ label: l, value })); return true; } catch (e) { setError(explain(e)); return false; } finally { work.running--; setState(null); }
  };
  const view = state ? <Progress {...state} /> : error ? <Note kind="bad" onClose={() => setError(null)}>{error}</Note> : null;
  return { busy: state !== null, run, view, setError };
}
