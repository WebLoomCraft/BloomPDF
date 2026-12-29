import type { ReactNode } from "react";
import type { ToolDef } from "../tools/registry";
import { Badge } from "./primitives";
import { cn } from "../utils/cn";

export function ToolLayout({
  tool,
  main,
  aside,
  extra,
}: {
  tool: ToolDef;
  main: ReactNode;
  aside: ReactNode;
  extra?: ReactNode;
}) {
  const Icon = tool.icon;
  return (
    <div className="animate-rise flex min-h-0 flex-col gap-4">
      <header className="flex items-start gap-3">
        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-abyss-800 text-teal-100">
          <Icon className="h-5 w-5" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-lg font-bold text-abyss-900">{tool.title}</h2>
            {tool.highlight ? <Badge tone="teal">{tool.highlight}</Badge> : null}
          </div>
          <p className="mt-0.5 text-[13px] leading-relaxed text-slate-500">{tool.blurb}</p>
        </div>
      </header>

      <div className="grid min-h-0 gap-4 xl:grid-cols-[minmax(0,1fr)_336px]">
        <div className="min-w-0">{main}</div>
        <aside className="min-w-0 xl:max-h-[calc(100vh-230px)] xl:overflow-y-auto xl:pr-1 scroll-thin">{aside}</aside>
      </div>
      {extra}
    </div>
  );
}

export function OptionGroup({
  title,
  children,
  desc,
}: {
  title: string;
  children: ReactNode;
  desc?: string;
}) {
  return (
    <section className="card p-4">
      <h3 className="text-[11px] font-bold tracking-widest text-abyss-700 uppercase">{title}</h3>
      {desc ? <p className="mt-1 mb-3 text-[11px] leading-snug text-slate-400">{desc}</p> : null}
      <div className={cn("space-y-3", desc && "mt-3")}>{children}</div>
    </section>
  );
}

export function ActionBar({
  children,
  note,
}: {
  children: ReactNode;
  note?: string;
}) {
  return (
    <div className="sticky bottom-0 -mx-4 mt-4 border-t border-slate-200 bg-white/90 px-4 py-3 backdrop-blur">
      <div className="flex flex-wrap items-center gap-2">{children}</div>
      {note ? <p className="mt-2 text-[11px] leading-snug text-slate-400">{note}</p> : null}
    </div>
  );
}
