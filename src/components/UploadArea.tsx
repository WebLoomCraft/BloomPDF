import { useState } from 'react';
import type { Doc } from '../lib/backend';
import { formatBytes } from '../lib/format';
import { useStore } from '../lib/store';
import { DropArea, Progress } from './ui';

export function UploadArea({ title = 'Upload a PDF', compact, onUploaded }: { title?: string; compact?: boolean; onUploaded?: (docs: Doc[]) => void }) {
  const { backend, upload } = useStore();
  const [now, setNow] = useState<{ name: string; fraction: number } | null>(null);
  if (now) return <div className="rounded-lg border border-line bg-white p-6"><Progress label={`${backend?.kind === 'server' ? 'Uploading' : 'Opening'} ${now.name}`} value={now.fraction} /></div>;
  return (
    <DropArea compact={compact} accept="application/pdf,.pdf" title={title}
      hint={`Drop files here or tap to choose. Up to ${formatBytes(backend?.maxFileBytes ?? 0)} each.`}
      onFiles={async files => {
        setNow({ name: files[0].name, fraction: 0 });
        const docs = await upload(files, (name, fraction) => setNow({ name, fraction }));
        setNow(null);
        if (docs.length) onUploaded?.(docs);
      }} />
  );
}
