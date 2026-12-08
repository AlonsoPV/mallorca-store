/**
 * Ensures integration tests never target customer/production databases.
 * Accepts only explicitly disposable TEST_DATABASE_URL values.
 */
export function assertDisposableTestDatabaseUrl(rawUrl, { allowEmbeddedMarker = true } = {}) {
  const value = String(rawUrl || "").trim();
  if (!value) {
    throw new Error(
      "BLOCKED: set TEST_DATABASE_URL to an isolated disposable Postgres (never production).",
    );
  }

  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error("BLOCKED: TEST_DATABASE_URL is not a valid URL.");
  }

  if (!/^postgres(ql)?:$/i.test(url.protocol)) {
    throw new Error("BLOCKED: TEST_DATABASE_URL must use the postgres protocol.");
  }

  const dbName = decodeURIComponent(url.pathname.replace(/^\//, "")).toLowerCase();
  const host = (url.hostname || "").toLowerCase();
  const isLocal =
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "::1" ||
    host === "0.0.0.0";
  const namedDisposable =
    dbName.includes("mallorca_test") ||
    dbName === "test" ||
    dbName.endsWith("_test") ||
    dbName.startsWith("test_");
  const queryDisposable =
    url.searchParams.get("mallorca_test") === "1" ||
    (allowEmbeddedMarker && url.searchParams.get("embedded_test") === "1");

  if (!isLocal && !namedDisposable && !queryDisposable) {
    throw new Error(
      "BLOCKED: TEST_DATABASE_URL rejected. Use localhost or a database name containing mallorca_test / *_test.",
    );
  }

  // Extra guard against obvious production Neon/Replit connection strings without test naming.
  const prodHints = ["neon.tech", "replit.com", "amazonaws.com", "supabase.co"];
  if (prodHints.some((h) => host.includes(h)) && !namedDisposable) {
    throw new Error(
      "BLOCKED: remote host looks production-like without a disposable database name (mallorca_test).",
    );
  }

  return { url: value, host, dbName, isLocal };
}

export function resolveIntegrationDatabaseUrl(env = process.env) {
  const testUrl = env.TEST_DATABASE_URL?.trim();
  const databaseUrl = env.DATABASE_URL?.trim();

  if (testUrl) {
    assertDisposableTestDatabaseUrl(testUrl);
    if (databaseUrl && databaseUrl !== testUrl) {
      throw new Error(
        "BLOCKED: DATABASE_URL differs from TEST_DATABASE_URL. Integration runs must use the same disposable URL.",
      );
    }
    return testUrl;
  }

  // Do NOT fall back to DATABASE_URL alone — that could point at production.
  if (databaseUrl) {
    throw new Error(
      "BLOCKED: DATABASE_URL is set but TEST_DATABASE_URL is missing. Refusing implicit production fallback.",
    );
  }

  return null;
}
