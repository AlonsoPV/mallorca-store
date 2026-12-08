#!/usr/bin/env node
/**
 * Prints CONFIGURED|MISSING|SAFE|UNSAFE for security-sensitive env slots — never values.
 */
const checks = [
  { name: "DATABASE_URL", keys: ["DATABASE_URL"] },
  { name: "TEST_DATABASE_URL", keys: ["TEST_DATABASE_URL"] },
  { name: "CLERK", keys: ["CLERK_SECRET_KEY", "CLERK_PUBLISHABLE_KEY", "VITE_CLERK_PUBLISHABLE_KEY"] },
  { name: "SMTP", keys: ["SMTP_HOST", "SMTP_USER", "SMTP_PASS", "SMTP_PASSWORD"] },
  { name: "GCS", keys: ["GCS_BUCKET", "GOOGLE_APPLICATION_CREDENTIALS", "GCS_CLIENT_EMAIL"] },
  { name: "PAYMENTS", keys: ["PAYMENT_SECRETS_KEY", "PAYPAL_CLIENT_SECRET", "MERCADOPAGO_ACCESS_TOKEN"] },
  { name: "INITIAL_ADMIN", keys: ["INITIAL_ADMIN_EMAIL"] },
  { name: "LOCAL_DEV_AUTH", keys: ["LOCAL_DEV_AUTH"] },
];

function classify(name, present) {
  if (name === "LOCAL_DEV_AUTH") {
    const raw = (process.env.LOCAL_DEV_AUTH || "").trim().toLowerCase();
    if (!raw || raw === "false" || raw === "0") return "SAFE";
    if (process.env.NODE_ENV === "production") return "UNSAFE";
    return "CONFIGURED";
  }
  if (name === "INITIAL_ADMIN") {
    return present ? "CONFIGURED" : "SAFE";
  }
  if (name === "TEST_DATABASE_URL") {
    return present ? "CONFIGURED" : "MISSING";
  }
  return present ? "CONFIGURED" : "MISSING";
}

const rows = checks.map(({ name, keys }) => {
  const present = keys.some((k) => {
    const v = process.env[k];
    return typeof v === "string" && v.trim().length > 0;
  });
  return { name, status: classify(name, present) };
});

console.log(JSON.stringify({ preflight: rows, note: "values never printed" }, null, 2));
const unsafe = rows.filter((r) => r.status === "UNSAFE");
if (unsafe.length) {
  console.error("UNSAFE configuration:", unsafe.map((r) => r.name).join(", "));
  process.exitCode = 1;
}
