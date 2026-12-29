/**
 * Publish bus. Every tool hands its result to `publish()`; the session provider
 * (which owns versions, the server mirror and downloads) registers the handler.
 */
export interface PublishOptions {
  /** Tool id, e.g. "compress". */
  tool: string;
  /** Human-readable description shown in the version history. */
  label: string;
  /** Output bytes. Omit for history-only events (e.g. ZIP exports). */
  bytes?: Uint8Array;
  /** File the edit applies to. */
  sourceId?: string;
  /**
   * replace — new current version of `sourceId`
   * branch  — saved + downloadable, but does not replace the working copy
   * new     — becomes a brand-new document in the workspace
   * event   — history entry only
   */
  mode?: "replace" | "branch" | "new" | "event";
  /** Name for `mode: "new"` documents. */
  name?: string;
  /** Hide the output from the Merge tool's page grid. */
  derived?: boolean;
  /** Trigger a browser download of the result (default true when bytes exist). */
  download?: boolean;
}

type Handler = (options: PublishOptions) => Promise<string | null>;

let handler: Handler | null = null;

export function registerPublisher(next: Handler | null): void {
  handler = next;
}

export async function publish(options: PublishOptions): Promise<string | null> {
  if (!handler) throw new Error("The workspace is not ready yet.");
  return handler(options);
}
