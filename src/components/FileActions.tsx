import { Download } from 'lucide-react';
import { latest, type Doc } from '../lib/backend';
import { useStore } from '../lib/store';
import { Button } from './ui';

/** Download buttons for the uploaded file and, once there are changes, the edited one. */
export function Downloads({ doc, strong }: { doc: Doc; strong?: boolean }) {
  const { download } = useStore();
  const current = latest(doc);
  const original = doc.versions.find(v => v.n === 1);
  const edited = current.n !== 1;
  if (!edited) return <Button onClick={() => download(doc, 1)}><Download className="size-4" aria-hidden /> Download</Button>;
  return (
    <>
      <Button look={strong ? 'primary' : 'secondary'} onClick={() => download(doc, current.n)}><Download className="size-4" aria-hidden /> Download edited</Button>
      {original && <Button onClick={() => download(doc, 1)}><Download className="size-4" aria-hidden /> Download original</Button>}
    </>
  );
}
