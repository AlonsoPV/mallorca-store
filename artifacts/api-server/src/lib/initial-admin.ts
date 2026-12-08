/** Fail-safe: unset/empty INITIAL_ADMIN_EMAIL never auto-promotes. */
export function shouldPromoteInitialAdmin(
  user: { email: string; role: string },
  initialAdminEmail = process.env.INITIAL_ADMIN_EMAIL?.trim().toLowerCase(),
): boolean {
  return Boolean(
    initialAdminEmail &&
      user.role !== "admin" &&
      user.email.toLowerCase() === initialAdminEmail.trim().toLowerCase(),
  );
}
