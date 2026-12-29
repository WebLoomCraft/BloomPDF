import type { ReactNode } from 'react';
import dockerfile from '../../Dockerfile?raw';
import nginx from '../../deploy/nginx.conf?raw';
import readme from '../../README.md?raw';
import security from '../../SECURITY.md?raw';
import { formatBytes } from '../lib/format';
import { useStore } from '../lib/store';

const Part = ({ title, children }: { title: string; children: ReactNode }) => <section><h2 className="text-lg font-bold">{title}</h2><div className="mt-2 space-y-3 leading-relaxed">{children}</div></section>;

export default function Privacy() {
  const { backend } = useStore();
  const minutes = Math.round((backend?.idleMs ?? 0) / 60_000);
  return (
    <div className="mx-auto max-w-3xl space-y-8">
      <h1 className="text-2xl font-bold tracking-tight sm:text-3xl">Privacy and hosting</h1>
      <Part title="Where your files are right now">
        {backend?.kind === 'server' ? (
          <p>Uploaded PDFs and their versions are on the server that runs this site. They are encrypted on its disk, and only this browser can open them. Each PDF can be up to {formatBytes(backend.maxFileBytes)}. A PDF and all of its versions are deleted after {minutes} minutes without activity on it, when you delete it, and when the server restarts.</p>
        ) : (
          <p>This copy of the app is running without its server, so your files are only in this browser tab's memory. They are gone after {minutes} minutes without activity, or when you refresh or close the tab.</p>
        )}
        <p>Editing itself runs in your browser. The app loads nothing from other websites and has no tracking.</p>
      </Part>
      <Part title="Using this with patient information">
        <p>No web application is officially "HIPAA certified". Once PDFs are uploaded, the server holds protected health information, even if only for a short time. Whoever runs it needs HTTPS, controlled access, and a business associate agreement with the hosting company if one is used.</p>
        <p>Your own computer matters too: use disk encryption and a screen lock, avoid browser extensions that read pages, and delete downloaded files once they have been submitted.</p>
      </Part>
      <Part title="For whoever installs it">
        <p>These files are part of the project.</p>
        {[['README.md', readme], ['SECURITY.md', security], ['Dockerfile', dockerfile], ['deploy/nginx.conf', nginx]].map(([name, body]) => (
          <details key={name} className="rounded-lg border border-line bg-white"><summary className="px-4 py-3 font-semibold">{name}</summary><pre className="max-h-96 overflow-auto border-t border-line p-4 text-xs leading-relaxed whitespace-pre-wrap">{body}</pre></details>
        ))}
      </Part>
    </div>
  );
}
