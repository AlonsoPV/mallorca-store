/** Safe client-facing validation message; keep Zod/schema detail in logs only. */
export function publicValidationError(
  fallback = "Datos inválidos",
  issueMessage?: string | null,
): string {
  const raw = String(issueMessage || "").trim();
  if (!raw) return fallback;
  // Allow short, human copy already written for forms; block schema dumps.
  if (raw.length > 120 || /expected|received|invalid_type|Required/i.test(raw)) {
    return fallback;
  }
  return raw;
}
