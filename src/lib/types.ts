interface MarkBase { id: string; page: number; x: number; y: number; w: number; h: number; color: string; size: number; /** Page width the coordinates refer to. */ pageW: number }
export type Mark = MarkBase & (
  | { kind: 'text'; text: string }
  | { kind: 'check' | 'cross' | 'highlight' | 'cover' }
  | { kind: 'ink'; points: [number, number][] }
  | { kind: 'image'; image: string }
);
export type MarkKind = Mark['kind'];
export interface PageItem { index: number; rotate: number }
export interface PageImage { jpeg: Uint8Array; w: number; h: number }
export interface ImageInput { bytes: Uint8Array; png: boolean }
export type StampOptions =
  | { kind: 'numbers'; text: string; position: string }
  | { kind: 'headerFooter'; header: string; footer: string }
  | { kind: 'watermark'; text: string; color: string; opacity: number };
