/**
 * ClearPacket privacy kernel.
 *
 * Installed once, before React mounts. It does three things:
 *   1. Blocks and records every outbound network attempt that is not same-origin.
 *   2. Replaces every browser persistence API with a throwing / recording shim.
 *   3. Maintains an in-memory ledger that the UI renders as the "Privacy Ledger".
 *
 * Nothing here ever writes to disk, storage, or the network.
 */

export type ViolationKind =
  | "network"
  | "websocket"
  | "beacon"
  | "eventsource"
  | "localstorage"
  | "sessionstorage"
  | "indexeddb"
  | "cachestorage"
  | "cookie";

export interface Violation {
  id: number;
  kind: ViolationKind;
  detail: string;
  blocked: boolean;
  at: number;
}

interface Ledger {
  violations: Violation[];
  blocked: number;
  storageCleared: string[];
  installedAt: number;
}

let counter = 0;
const listeners = new Set<() => void>();

export const ledger: Ledger = {
  violations: [],
  blocked: 0,
  storageCleared: [],
  installedAt: Date.now(),
};

export function record(kind: ViolationKind, detail: string, blocked: boolean) {
  if (blocked) ledger.blocked += 1;
  ledger.violations.unshift({ id: ++counter, kind, detail, blocked, at: Date.now() });
  if (ledger.violations.length > 60) ledger.violations.length = 60;
  listeners.forEach((fn) => fn());
}

export function subscribePrivacy(fn: () => void) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Describes where a request wants to go, and whether we will let it. */
function classify(rawUrl: unknown): { url: string; allowed: boolean } {
  let url = "unknown";
  try {
    url =
      typeof rawUrl === "string"
        ? rawUrl
        : rawUrl instanceof URL
          ? rawUrl.href
          : rawUrl instanceof Request
            ? rawUrl.url
            : String(rawUrl);
  } catch {
    url = "unparseable";
  }

  let allowed = false;
  try {
    if (url.startsWith("blob:") || url.startsWith("data:") || url.startsWith("about:")) {
      allowed = true;
    } else {
      const parsed = new URL(url, window.location.href);
      allowed = parsed.origin === window.location.origin;
    }
  } catch {
    allowed = false;
  }
  return { url, allowed };
}

/** ws(s)://host is the same origin as http(s)://host for our purposes. */
function socketAsHttp(rawUrl: string | URL): string {
  try {
    const u = new URL(String(rawUrl), window.location.href);
    if (u.protocol === "ws:") u.protocol = "http:";
    else if (u.protocol === "wss:") u.protocol = "https:";
    return u.href;
  } catch {
    return String(rawUrl);
  }
}

const BLOCKED_MESSAGE =
  "[ClearPacket] Outbound network request blocked. This application runs entirely in browser RAM " +
  "and never transmits document content. Set window.__clearpacket.bypass() (session-only, in-memory) " +
  "to lift the guard for debugging.";

let bypassed = false;
/** Escape hatch for an operator who genuinely needs to debug a different origin. In-memory only. */
function enableBypass() {
  bypassed = true;
}

export function installPrivacyKernel(): void {
  if ((window as any).__clearpacket) return;

  // ─── 1. fetch ───────────────────────────────────────────────────────────────
  const nativeFetch = window.fetch.bind(window);
  window.fetch = ((input: any, init?: RequestInit) => {
    const { url, allowed } = classify(input);
    if (!bypassed && !allowed) {
      record("network", url, true);
      return Promise.reject(new DOMException(BLOCKED_MESSAGE, "SecurityError"));
    }
    if (!allowed) record("network", url, false);
    return nativeFetch(input, init);
  }) as typeof fetch;

  // ─── 2. XMLHttpRequest ──────────────────────────────────────────────────────
  const XHR = window.XMLHttpRequest.prototype;
  const nativeOpen = XHR.open;
  XHR.open = function (this: XMLHttpRequest, method: string, url: string, ...rest: unknown[]) {
    const { allowed } = classify(url);
    if (!bypassed && !allowed) {
      record("network", `${method} ${url}`, true);
      throw new DOMException(BLOCKED_MESSAGE, "SecurityError");
    }
    return nativeOpen.call(this, method, url, ...(rest as [boolean, string?, string?]));
  } as typeof XHR.open;

  // ─── 3. WebSocket ───────────────────────────────────────────────────────────
  const NativeWebSocket = window.WebSocket;
  class GuardedWebSocket extends NativeWebSocket {
    constructor(url: string | URL, protocols?: string | string[]) {
      const { allowed } = classify(socketAsHttp(url));
      if (!bypassed && !allowed) {
        record("websocket", String(url), true);
        throw new DOMException(BLOCKED_MESSAGE, "SecurityError");
      }
      // Only cross-origin sockets (possible with the debug bypass) belong in the ledger.
      if (!allowed) record("websocket", String(url), false);
      super(url, protocols);
    }
  }
  window.WebSocket = GuardedWebSocket as unknown as typeof WebSocket;

  // ─── 4. sendBeacon ──────────────────────────────────────────────────────────
  if (navigator.sendBeacon) {
    const nativeBeacon = navigator.sendBeacon.bind(navigator);
    navigator.sendBeacon = ((url: string | URL, data?: BodyInit | null) => {
      const { allowed } = classify(url);
      if (!bypassed && !allowed) {
        record("beacon", String(url), true);
        return false;
      }
      if (!allowed) record("beacon", String(url), false);
      // Same-origin (or explicitly bypassed) beacons are actually sent, not silently dropped.
      return nativeBeacon(url, data);
    }) as typeof navigator.sendBeacon;
  }

  // ─── 5. EventSource ────────────────────────────────────────────────────────
  if (typeof window.EventSource === "function") {
    const NativeES = window.EventSource;
    class GuardedEventSource extends NativeES {
      constructor(url: string | URL, config?: EventSourceInit) {
        const { allowed } = classify(url);
        if (!bypassed && !allowed) {
          record("eventsource", String(url), true);
          throw new DOMException(BLOCKED_MESSAGE, "SecurityError");
        }
        super(url, config);
      }
    }
    window.EventSource = GuardedEventSource as unknown as typeof EventSource;
  }

  // ─── 6. Persistence shims ──────────────────────────────────────────────────
  const guardStorage = (store: Storage, kind: ViolationKind) => {
    store.setItem = (key: string, value: string) => {
      record(kind, `setItem("${key}") · ${value.length} bytes`, true);
      throw new DOMException(
        "[ClearPacket] Browser persistence is disabled. Document bytes and filenames are never written to storage.",
        "SecurityError",
      );
    };
    const removeItem = store.removeItem.bind(store);
    store.removeItem = (key: string) => {
      // Deleting is harmless — allow it so our own boot-time sweep works.
      return removeItem(key);
    };
    store.clear = () => record(kind, "clear()", false);
  };
  try {
    guardStorage(window.localStorage, "localstorage");
    guardStorage(window.sessionStorage, "sessionstorage");
  } catch {
    /* storage may be unavailable in hardened contexts — that is fine */
  }

  try {
    if (window.indexedDB) {
      window.indexedDB.open = ((name: string, _version?: number) => {
        record("indexeddb", `open("${name}")`, true);
        throw new DOMException("[ClearPacket] IndexedDB writes are disabled.", "SecurityError");
      }) as typeof window.indexedDB.open;
    }
  } catch {
    /* noop */
  }

  try {
    if (window.caches) {
      const nativeOpen = window.caches.open.bind(window.caches);
      window.caches.open = ((name: string) => {
        record("cachestorage", `caches.open("${name}")`, false);
        return nativeOpen(name);
      }) as typeof window.caches.open;
    }
  } catch {
    /* noop */
  }

  try {
    const cookieDesc = Object.getOwnPropertyDescriptor(document, "cookie");
    Object.defineProperty(document, "cookie", {
      configurable: true,
      get() {
        return cookieDesc?.get?.call(document) ?? "";
      },
      set(value: string) {
        record("cookie", String(value).split("=")[0] || "cookie", true);
        return;
      },
    });
  } catch {
    /* noop */
  }

  // ─── 7. Boot-time sweep: destroy anything that predates this session ───────
  try {
    for (const store of [window.localStorage, window.sessionStorage]) {
      let keys = 0;
      for (let i = store.length - 1; i >= 0; i--) {
        const k = store.key(i);
        if (k !== null) {
          store.removeItem(k);
          keys++;
        }
      }
      if (keys) ledger.storageCleared.push(`${store === window.localStorage ? "localStorage" : "sessionStorage"} (${keys} keys removed)`);
    }
    ledger.storageCleared.push("document.cookie (all future writes blocked)");
  } catch {
    /* noop */
  }

  try {
    if (window.indexedDB?.databases) {
      window.indexedDB.databases().then((dbs) => {
        dbs.forEach((db) => {
          if (!db.name) return;
          window.indexedDB.deleteDatabase(db.name);
          ledger.storageCleared.push(`IndexedDB "${db.name}" (deleted)`);
        });
      });
    }
  } catch {
    /* noop */
  }

  (window as any).__clearpacket = {
    privacy: ledger,
    bypass: enableBypass,
  };
}
