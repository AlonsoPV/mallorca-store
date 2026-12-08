import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const require = createRequire(path.join(root, "lib/db/package.json"));
const pg = require("pg");

function loadEnv(filePath) {
  if (!fs.existsSync(filePath)) return {};
  const out = {};
  for (const line of fs.readFileSync(filePath, "utf8").split(/\r?\n/)) {
    const m = line.match(/^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
    if (!m) continue;
    let value = m[2].trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    out[m[1]] = value;
  }
  return out;
}

const env = {
  ...loadEnv(path.join(root, ".env")),
  ...loadEnv(path.join(root, "artifacts/api-server/.env")),
};
const url = env.DATABASE_URL || "";
if (!url) {
  console.error("NO_DATABASE_URL");
  process.exit(1);
}

const parsed = new URL(url.replace(/^postgres(ql)?:/, "http:"));
console.log(
  JSON.stringify({
    host: parsed.hostname,
    db: parsed.pathname,
    user: parsed.username,
  }),
);

const client = new pg.Client({
  connectionString: url,
  ssl: parsed.hostname.includes("localhost") || parsed.hostname === "127.0.0.1"
    ? false
    : { rejectUnauthorized: false },
});

await client.connect();
try {
  const col = await client.query(`
    select column_name
    from information_schema.columns
    where table_schema = 'public'
      and table_name = 'carts'
      and column_name = 'access_token'
  `);
  console.log("access_token_present", col.rowCount > 0);

  try {
    const probe = await client.query(
      "select id, access_token is not null as has_token, status from carts limit 1",
    );
    console.log("select_with_access_token_ok", true, "rows", probe.rowCount);
  } catch (error) {
    console.log("select_with_access_token_ok", false, "code", error.code, "message", error.message);
  }
} finally {
  await client.end();
}
