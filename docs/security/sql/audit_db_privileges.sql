-- Privilege audit for Mallorca Postgres (Neon / Replit).
-- Alternativa A: authorization lives in the API; do NOT enable RLS in this cycle.
-- Run against a NON-PRODUCTION / read-only session when possible.
-- Do NOT apply RLS or revoke roles from this file in production without Ops approval.

-- Current role and bypass flags
SELECT
  current_user,
  session_user,
  current_setting('role', true) AS role_setting,
  rolsuper,
  rolbypassrls,
  rolcreaterole,
  rolcreatedb
FROM pg_roles
WHERE rolname = current_user;

-- Tables without RLS (expected under Alternativa A)
SELECT
  n.nspname AS schema,
  c.relname AS table_name,
  c.relrowsecurity AS rls_enabled,
  c.relforcerowsecurity AS rls_forced
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND c.relkind = 'r'
ORDER BY 1, 2;

-- Privileges granted on public tables to current / app roles
SELECT
  grantee,
  table_schema,
  table_name,
  privilege_type,
  is_grantable
FROM information_schema.role_table_grants
WHERE table_schema = 'public'
ORDER BY grantee, table_name, privilege_type;

-- Owners of public tables (expect a single app/migration owner)
SELECT
  n.nspname AS schema,
  c.relname AS table_name,
  pg_catalog.pg_get_userbyid(c.relowner) AS owner
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND c.relkind = 'r'
ORDER BY 1, 2;
