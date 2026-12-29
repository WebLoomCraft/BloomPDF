/**
 * Blob registry — every object URL the app creates is tracked here and revoked
 * explicitly. `URL.revokeObjectURL()` is called immediately after a download is
 * handed to the user and again on session wipe, so no document bytes stay
 * reachable longer than the download itself.
 */

const urls = new Set<string>();
const blobs = new Set<Blob>();
const buffers = new Set<ArrayBuffer>();

export function trackBlob(blob: Blob): Blob {
  blobs.add(blob);
  return blob;
}

export function trackBuffer(buffer: ArrayBuffer): ArrayBuffer {
  buffers.add(buffer);
  return buffer;
}

export function createTrackedUrl(blob: Blob): string {
  const url = URL.createObjectURL(blob);
  urls.add(url);
  return url;
}

export function revoke(url: string): void {
  if (!url) return;
  try {
    URL.revokeObjectURL(url);
  } catch {
    /* noop */
  }
  urls.delete(url);
}

export function liveHandles(): { urls: number; blobs: number; buffers: number; bytes: number } {
  let bytes = 0;
  blobs.forEach((b) => (bytes += b.size));
  buffers.forEach((b) => (bytes += b.byteLength));
  return { urls: urls.size, blobs: blobs.size, buffers: buffers.size, bytes };
}

/** Detach every handle we own. Returns the number of handles released. */
export function wipeHandles(): number {
  let released = urls.size + blobs.size + buffers.size;
  for (const url of Array.from(urls)) revoke(url);
  blobs.clear();
  buffers.clear();
  released += urls.size;
  try {
    // Best-effort hint to the JS engine that a large amount of memory is free.
    (window as any).gc?.();
  } catch {
    /* gc is not exposed outside of --js-flags contexts */
  }
  return released;
}
