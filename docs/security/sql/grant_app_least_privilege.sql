-- Grant DML-only privileges to mallorca_app on public tables/sequences.
-- Run as mallorca_migrator (or owner) after schema is applied.
-- Does NOT grant DDL (CREATE/ALTER/DROP) to mallorca_app.

GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO mallorca_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO mallorca_app;

ALTER DEFAULT PRIVILEGES FOR ROLE mallorca_migrator IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO mallorca_app;

ALTER DEFAULT PRIVILEGES FOR ROLE mallorca_migrator IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO mallorca_app;

-- Explicitly deny dangerous defaults if previously over-granted (safe no-op when absent).
REVOKE CREATE ON SCHEMA public FROM mallorca_app;
