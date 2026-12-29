import * as ops from './pdfOps';

/** Files leave the worker as Blobs, which the browser can keep on disk and pass around without copying. */
const pack = (v: unknown): unknown => {
  if (v instanceof Blob) return v;
  if (v instanceof Uint8Array) return new Blob([v as BlobPart], { type: 'application/pdf' });
  if (Array.isArray(v)) return v.map(pack);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, pack(x)]));
  return v;
};

self.onmessage = async ({ data: { op, args } }: MessageEvent<{ op: string; args: unknown[] }>) => {
  try {
    // The file is read here rather than on the page, so it exists in memory only once.
    if (args[0] instanceof Blob) args[0] = new Uint8Array(await args[0].arrayBuffer());
    self.postMessage({ result: pack(await (ops as any)[op](...args)) });
  } catch (err) {
    self.postMessage({ error: { message: err instanceof Error ? err.message : String(err), name: err instanceof ops.UserError ? 'UserError' : (err as Error)?.name } });
  }
};
