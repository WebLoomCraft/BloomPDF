/**
 * Client for the optional temporary-workspace server (server/index.mjs).
 * Same-origin only. The workspace token lives in this module's memory — it is
 * never written to storage, cookies or the URL.
 */

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export interface ServerVersion {
  n: number;
  label: string;
  tool: string;
  at: number;
  size: number;
  applied: boolean;
}

export interface ServerFile {
  id: string;
  name: string;
  mime: string;
  createdAt: number;
  current: number;
  versions: ServerVersion[];
}

export interface ServerMeta {
  usedBytes: number;
  maxBytes: number;
  idleMs: number;
  expiresAt: number;
  serverTime: number;
}

export interface ServerState extends ServerMeta {
  files: ServerFile[];
}

export interface Health {
  ok: boolean;
  service: string;
  maxBytes: number;
  idleMs: number;
}

let token: string | null = null;

export const hasSession = () => token !== null;
export const clearSession = () => {
  token = null;
};

const auth = (extra: Record<string, string> = {}): Record<string, string> =>
  token ? { "X-CP-Token": token, ...extra } : extra;

async function parse<T>(res: Response): Promise<T> {
  if (res.ok) return (await res.json().catch(() => ({}))) as T;
  let message = res.statusText || `HTTP ${res.status}`;
  try {
    const body = (await res.json()) as { error?: string };
    if (body.error) message = body.error;
  } catch {
    /* non-JSON error body */
  }
  throw new ApiError(res.status, message);
}

/** Returns null when the host is static-only (no /api) so the UI can fall back to local mode. */
export async function health(): Promise<Health | null> {
  try {
    const res = await fetch("/api/health", { cache: "no-store" });
    if (!res.ok || !(res.headers.get("content-type") ?? "").includes("json")) return null;
    const body = (await res.json()) as Health;
    return body?.service === "clearpacket" ? body : null;
  } catch {
    return null;
  }
}

export async function ensureSession(): Promise<ServerMeta> {
  if (token) return getState();
  const res = await fetch("/api/session", { method: "POST" });
  const body = await parse<ServerMeta & { token: string }>(res);
  token = body.token;
  return body;
}

export async function getState(): Promise<ServerState> {
  return parse<ServerState>(await fetch("/api/session", { headers: auth(), cache: "no-store" }));
}

export async function touch(): Promise<ServerMeta> {
  return parse<ServerMeta>(await fetch("/api/session/touch", { method: "POST", headers: auth() }));
}

export async function endSession(): Promise<void> {
  if (!token) return;
  const headers = auth();
  token = null;
  await fetch("/api/session", { method: "DELETE", headers, keepalive: true }).catch(() => {});
}

/** Fire-and-forget variant for `pagehide`. */
export function endSessionOnExit(): void {
  if (!token) return;
  void fetch("/api/session", { method: "DELETE", headers: auth(), keepalive: true }).catch(() => {});
}

function xhrUpload<T>(
  url: string,
  body: Uint8Array,
  headers: Record<string, string>,
  onProgress?: (pct: number) => void,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", url);
    for (const [k, v] of Object.entries(headers)) xhr.setRequestHeader(k, v);
    xhr.setRequestHeader("Content-Type", "application/octet-stream");
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress?.((e.loaded / e.total) * 100);
    };
    xhr.onload = () => {
      let json: { error?: string } = {};
      try {
        json = JSON.parse(xhr.responseText);
      } catch {
        /* ignore */
      }
      if (xhr.status >= 200 && xhr.status < 300) resolve(json as T);
      else reject(new ApiError(xhr.status, json.error ?? `HTTP ${xhr.status}`));
    };
    xhr.onerror = () => reject(new ApiError(0, "Could not reach the temporary workspace server."));
    xhr.onabort = () => reject(new ApiError(0, "Upload cancelled."));
    xhr.send(body as unknown as XMLHttpRequestBodyInit);
  });
}

export function uploadFile(
  bytes: Uint8Array,
  name: string,
  mime: string,
  onProgress?: (pct: number) => void,
): Promise<{ file: ServerFile } & ServerMeta> {
  return xhrUpload(
    "/api/files",
    bytes,
    auth({ "X-File-Name": encodeURIComponent(name), "X-File-Mime": encodeURIComponent(mime || "application/octet-stream") }),
    onProgress,
  );
}

export function uploadVersion(
  fileId: string,
  bytes: Uint8Array,
  meta: { n: number; label: string; tool: string; applied: boolean },
  onProgress?: (pct: number) => void,
): Promise<{ file: ServerFile; n: number } & ServerMeta> {
  return xhrUpload(
    `/api/files/${fileId}/versions`,
    bytes,
    auth({
      "X-Version-N": String(meta.n),
      "X-Label": encodeURIComponent(meta.label),
      "X-Tool": encodeURIComponent(meta.tool),
      "X-Applied": meta.applied ? "1" : "0",
    }),
    onProgress,
  );
}

export async function deleteFile(fileId: string): Promise<ServerMeta> {
  return parse(await fetch(`/api/files/${fileId}`, { method: "DELETE", headers: auth() }));
}

export async function deleteVersion(fileId: string, n: number): Promise<ServerMeta> {
  return parse(await fetch(`/api/files/${fileId}/versions/${n}`, { method: "DELETE", headers: auth() }));
}

export async function fetchVersion(fileId: string, n: number): Promise<Uint8Array> {
  const res = await fetch(`/api/files/${fileId}/versions/${n}/raw`, { headers: auth() });
  if (!res.ok) await parse(res);
  return new Uint8Array(await res.arrayBuffer());
}

/** One-time, 60-second link so the browser can stream a large download natively. */
export async function ticketUrl(fileId: string, n: number, downloadName: string): Promise<string> {
  const res = await fetch(`/api/files/${fileId}/versions/${n}/ticket`, {
    method: "POST",
    headers: auth({ "X-Download-Name": encodeURIComponent(downloadName) }),
  });
  return (await parse<{ url: string }>(res)).url;
}
