import { useEffect, useRef, type ReactNode } from "react";
import { Check, Info, Loader2, TriangleAlert, X } from "lucide-react";
import { cn } from "../utils/cn";

export function Badge({
  children,
  tone = "slate",
  className,
}: {
  children: ReactNode;
  tone?: "slate" | "teal" | "amber" | "rose" | "green" | "ink";
  className?: string;
}) {
  const tones: Record<string, string> = {
    slate: "bg-slate-100 text-slate-600",
    teal: "bg-teal-50 text-teal-700 ring-1 ring-teal-200/70",
    amber: "bg-amber-50 text-amber-700 ring-1 ring-amber-200/70",
    rose: "bg-rose-50 text-rose-700 ring-1 ring-rose-200/70",
    green: "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200/70",
    ink: "bg-abyss-800 text-teal-100",
  };
  return <span className={cn("chip", tones[tone], className)}>{children}</span>;
}

export function Stat({
  label,
  value,
  sub,
  tone = "slate",
}: {
  label: string;
  value: ReactNode;
  sub?: ReactNode;
  tone?: "slate" | "teal" | "amber" | "rose";
}) {
  const tones: Record<string, string> = {
    slate: "text-slate-800",
    teal: "text-teal-700",
    amber: "text-amber-600",
    rose: "text-rose-600",
  };
  return (
    <div className="rounded-xl border border-slate-200 bg-white px-3 py-2.5">
      <div className="text-[10px] font-bold tracking-widest text-slate-400 uppercase">{label}</div>
      <div className={cn("mt-0.5 text-lg font-bold tabular-nums", tones[tone])}>{value}</div>
      {sub ? <div className="mt-0.5 text-[11px] leading-snug text-slate-500">{sub}</div> : null}
    </div>
  );
}

export function Progress({ pct, message }: { pct: number; message?: string }) {
  return (
    <div className="w-full">
      <div className="mb-1.5 flex items-center justify-between text-xs">
        <span className="font-medium text-slate-600">{message ?? "Working…"}</span>
        <span className="font-bold tabular-nums text-abyss-700">{Math.round(pct)}%</span>
      </div>
      <div className="h-2 w-full overflow-hidden rounded-full bg-slate-200">
        <div
          className="h-full rounded-full bg-gradient-to-r from-abyss-700 to-teal-500 transition-all duration-300"
          style={{ width: `${Math.max(2, Math.min(100, pct))}%` }}
        />
      </div>
    </div>
  );
}

export function Field({
  label,
  hint,
  children,
  inline,
}: {
  label: string;
  hint?: string;
  children: ReactNode;
  inline?: boolean;
}) {
  return (
    <div className={cn(inline && "flex items-center justify-between gap-3")}>
      <label className={cn("field-label", inline && "mb-0 shrink-0")}>{label}</label>
      <div className={inline ? "w-auto shrink-0" : undefined}>{children}</div>
      {hint && !inline ? <p className="mt-1 text-[11px] leading-snug text-slate-400">{hint}</p> : null}
    </div>
  );
}

export function Select({
  value,
  onChange,
  options,
  className,
}: {
  value: string;
  onChange: (v: string) => void;
  options: { value: string; label: string }[];
  className?: string;
}) {
  return (
    <select
      className={cn("input cursor-pointer appearance-none pr-8", className)}
      value={value}
      onChange={(e) => onChange(e.target.value)}
    >
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

export function Range({
  value,
  onChange,
  min,
  max,
  step = 1,
}: {
  value: number;
  onChange: (v: number) => void;
  min: number;
  max: number;
  step?: number;
}) {
  return (
    <input
      type="range"
      className="h-2 w-full cursor-pointer appearance-none rounded-full bg-slate-200 accent-teal-700"
      value={value}
      min={min}
      max={max}
      step={step}
      onChange={(e) => onChange(Number(e.target.value))}
    />
  );
}

export function Switch({
  checked,
  onChange,
  locked,
  label,
  hint,
}: {
  checked: boolean;
  onChange?: (v: boolean) => void;
  /** Always-on behaviour shown for transparency; not interactive. */
  locked?: boolean;
  label: string;
  hint?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => (locked ? undefined : onChange?.(!checked))}
      className={cn(
        "flex w-full items-start gap-3 rounded-lg px-1 py-1.5 text-left transition",
        locked ? "cursor-default" : "hover:bg-slate-50",
      )}
    >
      <span
        className={cn(
          "mt-0.5 flex h-5 w-9 shrink-0 items-center rounded-full p-0.5 transition",
          checked ? "bg-teal-600" : "bg-slate-300",
        )}
      >
        <span className={cn("h-4 w-4 rounded-full bg-white shadow transition", checked && "translate-x-4")} />
      </span>
      <span className="min-w-0">
        <span className="block text-sm font-semibold text-slate-700">{label}</span>
        {hint ? <span className="mt-0.5 block text-[11px] leading-snug text-slate-400">{hint}</span> : null}
      </span>
    </button>
  );
}

export function Notice({
  tone = "info",
  title,
  children,
  onClose,
}: {
  tone?: "info" | "warn" | "error" | "ok";
  title?: string;
  children?: ReactNode;
  onClose?: () => void;
}) {
  const map = {
    info: { cls: "border-abyss-200 bg-abyss-50 text-abyss-800", Icon: Info },
    warn: { cls: "border-amber-300 bg-amber-50 text-amber-900", Icon: TriangleAlert },
    error: { cls: "border-rose-300 bg-rose-50 text-rose-900", Icon: TriangleAlert },
    ok: { cls: "border-emerald-300 bg-emerald-50 text-emerald-900", Icon: Check },
  }[tone];
  const Icon = map.Icon;
  return (
    <div className={cn("flex gap-2.5 rounded-xl border px-3.5 py-3 text-[13px] leading-relaxed", map.cls)}>
      <Icon className="mt-0.5 h-4 w-4 shrink-0" />
      <div className="min-w-0 flex-1">
        {title ? <div className="font-bold">{title}</div> : null}
        {children}
      </div>
      {onClose ? (
        <button onClick={onClose} aria-label="Dismiss" className="shrink-0 opacity-60 hover:opacity-100">
          <X className="h-4 w-4" />
        </button>
      ) : null}
    </div>
  );
}

export function EmptyState({
  icon,
  title,
  children,
}: {
  icon: ReactNode;
  title: string;
  children?: ReactNode;
}) {
  return (
    <div className="flex h-full min-h-[240px] flex-col items-center justify-center gap-3 rounded-2xl border border-dashed border-slate-300 bg-slate-50/60 px-6 py-12 text-center">
      <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-white text-abyss-700 shadow-sm ring-1 ring-slate-200">
        {icon}
      </div>
      <div className="text-base font-bold text-slate-700">{title}</div>
      <p className="max-w-sm text-[13px] leading-relaxed text-slate-500">{children}</p>
    </div>
  );
}

export function Spinner({ className }: { className?: string }) {
  return <Loader2 className={cn("h-4 w-4 animate-spin", className)} />;
}

export function Modal({
  open,
  onClose,
  title,
  children,
  width = "max-w-lg",
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  width?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-abyss-950/45 backdrop-blur-sm" onClick={onClose} />
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className={cn(
          "card animate-rise relative z-10 max-h-[86vh] w-full overflow-y-auto p-5 scroll-thin",
          width,
        )}
      >
        <div className="mb-3 flex items-start justify-between gap-4">
          <h3 className="text-lg font-bold text-abyss-900">{title}</h3>
          <button onClick={onClose} className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700">
            <X className="h-4 w-4" />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}


