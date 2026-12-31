import { useEffect, useState } from "react";
import { useSession, type SessionFile } from "../state/session";
import { Progress, Select } from "../components/primitives";
import { formatBytes } from "../lib/format";

/** Building blocks every tool page shares. */

export function pdfFilesOf(files: SessionFile[]): SessionFile[] {
  return files.filter((f) => f.kind === "pdf");
}

/**
 * The PDF a tool works on: the one picked in the Source dropdown, or the first loaded PDF.
 * When the picked file is removed the choice moves to whatever is now first.
 */
export function usePdfSource() {
  const { files } = useSession();
  const pdfs = pdfFilesOf(files);
  const [sourceId, setSourceId] = useState("");
  const source: SessionFile | undefined = pdfs.find((f) => f.id === sourceId) ?? pdfs[0];
  const ids = pdfs.map((f) => f.id).join("|");
  useEffect(() => {
    if (!pdfs.some((f) => f.id === sourceId)) setSourceId(source?.id ?? "");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ids]);
  return { pdfs, source, setSourceId };
}

/** Dropdown of loaded PDFs (name · pages · size). */
export function SourcePicker({
  pdfs,
  source,
  onChange,
}: {
  pdfs: SessionFile[];
  source: SessionFile | undefined;
  onChange: (id: string) => void;
}) {
  return (
    <Select
      value={source?.id ?? ""}
      onChange={onChange}
      options={pdfs.map((f) => ({ value: f.id, label: `${f.name} · ${f.pageCount}p · ${formatBytes(f.size)}` }))}
    />
  );
}

/** The running job's progress bar, shown at the top of a tool's side panel. */
export function ProgressCard() {
  const { progress } = useSession();
  if (!progress) return null;
  return (
    <div className="card p-4">
      <Progress pct={progress.pct} message={progress.message} />
    </div>
  );
}
