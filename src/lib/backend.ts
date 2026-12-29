// Where documents live. With the RedactPDF server they are stored there temporarily; without it, in this tab's memory.
import { formatBytes, uid } from './format';
import { UserError } from './ops';

export const MB = 1024 * 1024;

export interface Version { n: number; action: string; detail: string; size: number; createdAt: number }
export interface Doc { id: string; name: string; createdAt: number; expiresAt: number; versions: Version[] }
export interface Change { action: string; detail?: string }
export type Progress = (fraction: number) => void;

export interface Backend {
  kind: 'server' | 'browser';
  maxFileBytes: number;
  idleMs: number;
  list(): Promise<Doc[]>;
  create(name: string, blob: Blob, change: Change, onProgress?: Progress): Promise<Doc>;
  addVersion(id: string, blob: Blob, change: Change, onProgress?: Progress): Promise<Doc>;
  restore(id: string, n: number): Promise<Doc>;
  getBlob(id: string, n: number): Promise<Blob>;
  /** A direct link to a version, if the server can stream it. */
  link(id: string, n: number): string | null;
  touch(id: string): Promise<Doc>;
  removeVersion(id: string, n: number): Promise<Doc>;
  remove(id: string): Promise<void>;
  wipe(): Promise<void>;
}

export class GoneError extends UserError {}

export const latest = (doc: Doc) => doc.versions[doc.versions.length - 1];

/** Refuses files over the limit, and files that are not PDFs, before any upload starts. */
export async function checkPdf(blob: Blob, name: string, max: number) {
  if (blob.size > max) throw new UserError(`"${name}" is ${formatBytes(blob.size)}. The limit is ${formatBytes(max)} per file.`);
  if (!(await blob.slice(0, 1024).text()).includes('%PDF-')) throw new UserError(`"${name}" is not a PDF.`);
}

type WireDoc = Omit<Doc, 'expiresAt'> & { expiresInMs: number };
const fromWire = ({ expiresInMs, ...d }: WireDoc): Doc => ({ ...d, expiresAt: Date.now() + expiresInMs });
const HEADERS = { 'X-RedactPDF': '1' };

function serverBackend(base: string, maxFileBytes: number, idleMs: number): Backend {
  // The last few versions are kept at hand so opening one just uploaded does not download it again.
  const recent = new Map<string, Blob>();
  const remember = (id: string, n: number, blob: Blob) => {
    recent.set(`${id}/${n}`, blob);
    for (const key of recent.keys()) if (recent.size > 3) recent.delete(key);
  };
  const forget = (prefix: string) => { for (const key of recent.keys()) if (key.startsWith(prefix)) recent.delete(key); };

  const fail = (status: number, body: { error?: string; message?: string } | null): never => {
    const message = body?.message || `The server could not do that (error ${status}). Try again.`;
    throw status === 404 && body?.error === 'gone' ? new GoneError(message) : new UserError(message);
  };
  const request = async (path: string, method = 'GET') => {
    let res: Response;
    try { res = await fetch(base + path, { method, headers: HEADERS, cache: 'no-store' }); } catch { throw new UserError('The server cannot be reached. Check your connection and try again.'); }
    if (!res.ok) fail(res.status, await res.json().catch(() => null));
    return res;
  };
  const doc = async (path: string, method: string) => fromWire(await (await request(path, method)).json());

  // XMLHttpRequest rather than fetch, because only it reports upload progress.
  const send = (path: string, blob: Blob, headers: Record<string, string>, onProgress?: Progress) => new Promise<Doc>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', base + path);
    for (const [k, v] of Object.entries({ ...HEADERS, ...headers })) xhr.setRequestHeader(k, v);
    xhr.upload.onprogress = e => onProgress?.(e.total ? e.loaded / e.total : 0);
    xhr.onerror = () => reject(new UserError('The upload was interrupted. Check your connection and try again.'));
    xhr.onload = () => {
      let body = null;
      try { body = JSON.parse(xhr.responseText); } catch { /* not from the app server */ }
      if (xhr.status === 201 && body) return resolve(fromWire(body));
      try { fail(xhr.status, body); } catch (e) { reject(e); }
    };
    xhr.send(blob);
  });
  const changeHeaders = (c: Change) => ({ 'X-Action': encodeURIComponent(c.action), 'X-Detail': encodeURIComponent((c.detail ?? '').slice(0, 300)) });

  return {
    kind: 'server', maxFileBytes, idleMs,
    list: async () => ((await (await request('/documents')).json()).documents as WireDoc[]).map(fromWire),
    async create(name, blob, change, onProgress) {
      const d = await send('/documents', blob, { 'X-File-Name': encodeURIComponent(name.slice(0, 200)), ...changeHeaders(change) }, onProgress);
      remember(d.id, latest(d).n, blob);
      return d;
    },
    async addVersion(id, blob, change, onProgress) {
      const d = await send(`/documents/${id}/versions`, blob, changeHeaders(change), onProgress);
      remember(id, latest(d).n, blob);
      return d;
    },
    restore: (id, n) => doc(`/documents/${id}/versions/${n}/restore`, 'POST'),
    async getBlob(id, n) {
      const hit = recent.get(`${id}/${n}`);
      if (hit) return hit;
      const blob = await (await request(`/documents/${id}/versions/${n}/file`)).blob();
      remember(id, n, blob);
      return blob;
    },
    link: (id, n) => `${base}/documents/${id}/versions/${n}/file`,
    touch: id => doc(`/documents/${id}/touch`, 'POST'),
    removeVersion: (id, n) => { forget(`${id}/${n}`); return doc(`/documents/${id}/versions/${n}`, 'DELETE'); },
    async remove(id) { forget(`${id}/`); await request(`/documents/${id}`, 'DELETE'); },
    async wipe() { recent.clear(); await request('/session', 'DELETE'); },
  };
}

export function browserBackend(maxFileBytes = 500 * MB, idleMs = 30 * 60_000): Backend {
  const docs = new Map<string, Doc & { blobs: Map<number, Blob>; next: number }>();
  const get = (id: string) => {
    const d = docs.get(id);
    if (!d) throw new GoneError('This file was deleted from this tab after a period without activity.');
    return d;
  };
  const view = (id: string): Doc => { const { blobs: _b, next: _n, ...d } = get(id); return { ...d, versions: [...d.versions] }; };
  const add = (id: string, blob: Blob, { action, detail = '' }: Change) => {
    if (blob.size > maxFileBytes) throw new UserError(`The result is ${formatBytes(blob.size)}, over the ${formatBytes(maxFileBytes)} limit per file.`);
    const d = get(id);
    const n = d.next++;
    d.blobs.set(n, blob);
    d.versions.push({ n, action, detail, size: blob.size, createdAt: Date.now() });
    d.expiresAt = Date.now() + idleMs;
    return view(id);
  };
  const purge = () => { for (const [id, d] of docs) if (d.expiresAt <= Date.now()) docs.delete(id); };
  return {
    kind: 'browser', maxFileBytes, idleMs,
    async list() { purge(); return [...docs.keys()].map(view); },
    async create(name, blob, change) {
      const id = uid();
      docs.set(id, { id, name, createdAt: Date.now(), expiresAt: 0, versions: [], blobs: new Map(), next: 1 });
      try { return add(id, blob, change); } catch (e) { docs.delete(id); throw e; }
    },
    async addVersion(id, blob, change) { return add(id, blob, change); },
    async restore(id, n) { const v = get(id).versions.find(x => x.n === n)!; return add(id, get(id).blobs.get(n)!, { action: `Restored version ${n}`, detail: v.action }); },
    async getBlob(id, n) { return get(id).blobs.get(n)!; },
    link: () => null,
    async touch(id) { purge(); get(id).expiresAt = Date.now() + idleMs; return view(id); },
    async removeVersion(id, n) { const d = get(id); d.versions = d.versions.filter(v => v.n !== n); d.blobs.delete(n); return view(id); },
    async remove(id) { docs.delete(id); },
    async wipe() { docs.clear(); },
  };
}

export async function connect(): Promise<Backend> {
  const base = new URL('api', document.baseURI).href;
  try {
    const res = await fetch(`${base}/health`, { cache: 'no-store', signal: AbortSignal.timeout(6000) });
    const info = await res.json();
    if (info.service === 'redactpdf') return serverBackend(base, info.maxFileBytes, info.idleMs);
  } catch { /* a static host answers with a page or an error: no server */ }
  return browserBackend();
}
