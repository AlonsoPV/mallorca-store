export const MAX_MENU_BYTES: number;

export type StoreMenuKey =
  | { key: "global"; scope: "global"; branchId: null }
  | { key: string; scope: "branch"; branchId: number };

export function parseMenuKey(raw: unknown): StoreMenuKey | null;
export function isPdfBuffer(buffer: unknown): buffer is Buffer;
export function safePdfName(name: unknown): string;
export function pdfContentDisposition(fileName: string): string;
