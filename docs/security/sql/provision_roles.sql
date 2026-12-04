-- Provision least-privilege roles for Mallorca (Alternativa A: no RLS).
-- Run as a database owner / superuser on disposable Postgres or Neon (Ops only).
-- After CREATE ROLE, set strong passwords with ALTER ROLE ... PASSWORD.
-- Roles must NOT be SUPERUSER, BYPASSRLS, CREATEROLE, or CREATEDB.
--
-- Database CONNECT grants are applied by the runner (database name is environment-specific).

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mallorca_migrator') THEN
    CREATE ROLE mallorca_migrator LOGIN PASSWORD 'CHANGE_ME_MIGRATOR'
      NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT;
  ELSE
    ALTER ROLE mallorca_migrator WITH LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mallorca_app') THEN
    CREATE ROLE mallorca_app LOGIN PASSWORD 'CHANGE_ME_APP'
      NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE INHERIT;
  ELSE
    ALTER ROLE mallorca_app WITH LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE INHERIT;
  END IF;
END
$$;

GRANT USAGE, CREATE ON SCHEMA public TO mallorca_migrator;
GRANT USAGE ON SCHEMA public TO mallorca_app;
