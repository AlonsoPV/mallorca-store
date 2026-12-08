-- Verify mallorca_app least-privilege posture. Returns one row: status PASS|FAIL.
-- Intended for Ops (read-only against Neon) and disposable CI/local runners.

WITH role_flags AS (
  SELECT
    rolname,
    rolsuper,
    rolbypassrls,
    rolcreaterole,
    rolcreatedb
  FROM pg_roles
  WHERE rolname = 'mallorca_app'
),
ddl_grants AS (
  SELECT count(*)::int AS dangerous
  FROM information_schema.role_table_grants
  WHERE grantee = 'mallorca_app'
    AND table_schema = 'public'
    AND privilege_type IN ('TRUNCATE', 'REFERENCES', 'TRIGGER')
),
has_dml AS (
  SELECT count(*)::int AS n
  FROM information_schema.role_table_grants
  WHERE grantee = 'mallorca_app'
    AND table_schema = 'public'
    AND privilege_type IN ('SELECT', 'INSERT', 'UPDATE', 'DELETE')
)
SELECT
  CASE
    WHEN NOT EXISTS (SELECT 1 FROM role_flags) THEN 'FAIL'
    WHEN (SELECT rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb FROM role_flags) THEN 'FAIL'
    WHEN (SELECT dangerous FROM ddl_grants) > 0 THEN 'FAIL'
    WHEN (SELECT n FROM has_dml) = 0 THEN 'FAIL'
    ELSE 'PASS'
  END AS status,
  (SELECT rolsuper FROM role_flags) AS rolsuper,
  (SELECT rolbypassrls FROM role_flags) AS rolbypassrls,
  (SELECT rolcreaterole FROM role_flags) AS rolcreaterole,
  (SELECT rolcreatedb FROM role_flags) AS rolcreatedb,
  (SELECT n FROM has_dml) AS dml_grant_count;
