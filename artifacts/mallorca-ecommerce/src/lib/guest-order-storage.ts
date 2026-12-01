export const LAST_GUEST_ORDER_KEY = "mallorca_last_guest_order";

export type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export function rememberGuestOrderUrl(
  url: string,
  session: StorageLike = window.sessionStorage,
  legacy: StorageLike = window.localStorage,
): boolean {
  let stored = false;
  try {
    session.setItem(LAST_GUEST_ORDER_KEY, url);
    stored = true;
  } catch {
    /* The current receipt URL remains usable if session storage is unavailable. */
  }
  try {
    legacy.removeItem(LAST_GUEST_ORDER_KEY);
  } catch {
    /* Best-effort cleanup of the old persistent copy. */
  }
  return stored;
}

export function readLastGuestOrderUrl(
  session: StorageLike = window.sessionStorage,
): string | null {
  try {
    return session.getItem(LAST_GUEST_ORDER_KEY);
  } catch {
    return null;
  }
}

export function clearLegacyGuestOrderUrl(
  legacy: StorageLike = window.localStorage,
): void {
  try {
    legacy.removeItem(LAST_GUEST_ORDER_KEY);
  } catch {
    /* Keep checkout usable when browser storage is disabled. */
  }
}
