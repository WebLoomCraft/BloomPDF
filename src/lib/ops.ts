import OpsWorker from './ops.worker?worker&inline';
import type * as Ops from './pdfOps';

type OpName = { [K in keyof typeof Ops]: (typeof Ops)[K] extends (...a: any[]) => Promise<any> ? K : never }[keyof typeof Ops];

/** The worker reads its input file from a Blob and returns files as Blobs. */
type Packed<T> = T extends Uint8Array | Blob ? Blob : T extends (infer U)[] ? Packed<U>[] : T extends object ? { [K in keyof T]: Packed<T[K]> } : T;
type Input<A extends unknown[]> = A extends [Uint8Array, ...infer R] ? [Blob, ...R] : A;

/** An error whose message is written for the person using the app. */
export class UserError extends Error {}

/** Runs one PDF operation in its own worker. The worker is closed afterwards, which frees its memory. */
export function runOp<K extends OpName>(op: K, ...args: Input<Parameters<(typeof Ops)[K]>>): Promise<Packed<Awaited<ReturnType<(typeof Ops)[K]>>>> {
  return new Promise((resolve, reject) => {
    const worker = new OpsWorker();
    const end = (fn: () => void) => { worker.terminate(); fn(); };
    worker.onmessage = ({ data }) => end(() => {
      if (!data.error) return resolve(data.result);
      reject(data.error.name === 'UserError' ? new UserError(data.error.message) : Object.assign(new Error(data.error.message), { name: data.error.name }));
    });
    worker.onerror = e => end(() => reject(new Error(e.message || 'The PDF engine stopped unexpectedly.')));
    worker.postMessage({ op, args });
  });
}

export function explain(err: unknown): string {
  if (err instanceof UserError) return err.message;
  const e = err as Error;
  if (e?.name === 'RangeError' || /allocation|out of memory|array length/i.test(e?.message ?? '')) {
    return 'This device ran out of memory for a file this large. Close other tabs, split the file into parts, or use a computer with more memory.';
  }
  console.error(err);
  return `This did not work: ${e?.message || 'unknown error'}. Your saved versions are unchanged.`;
}
