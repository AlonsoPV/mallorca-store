declare module "../../store-menu.mjs" {
  export const MAX_MENU_BYTES: number;
  export function parseMenuKey(raw: unknown): {
    key: string;
    scope: "global" | "branch";
    branchId: number | null;
  } | null;
  export function isPdfBuffer(buffer: unknown): boolean;
  export function safePdfName(name: unknown): string;
  export function pdfContentDisposition(fileName: unknown): string;
}
