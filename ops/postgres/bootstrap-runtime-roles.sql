-- One-time bootstrap for a dedicated FixIt database. Run as the RDS master
-- operator from an isolated task. This creates identities without passwords;
-- set passwords from protected Secrets Manager values in a separate psql task.
-- Do not use this script on a shared or pre-existing database.
BEGIN;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fixit_migration_owner') THEN
    CREATE ROLE fixit_migration_owner LOGIN INHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fixit_auth_runtime') THEN
    CREATE ROLE fixit_auth_runtime NOLOGIN INHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fixit_tickets_runtime') THEN
    CREATE ROLE fixit_tickets_runtime NOLOGIN INHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fixit_auth_app') THEN
    CREATE ROLE fixit_auth_app LOGIN INHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fixit_tickets_app') THEN
    CREATE ROLE fixit_tickets_app LOGIN INHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
  END IF;
END
$$;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_roles
    WHERE rolname IN ('fixit_migration_owner', 'fixit_auth_app', 'fixit_tickets_app')
      AND (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls OR NOT rolcanlogin)
  ) OR EXISTS (
    SELECT 1 FROM pg_roles
    WHERE rolname IN ('fixit_auth_runtime', 'fixit_tickets_runtime')
      AND (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls OR rolcanlogin)
  ) THEN
    RAISE EXCEPTION 'Existing FixIt roles have unsafe attributes; review manually';
  END IF;
END
$$;

GRANT fixit_auth_runtime TO fixit_auth_app;
GRANT fixit_tickets_runtime TO fixit_tickets_app;
GRANT CONNECT, CREATE ON DATABASE fixit TO fixit_migration_owner;
-- Prisma records the applied migration history in public before app schemas exist.
GRANT USAGE, CREATE ON SCHEMA public TO fixit_migration_owner;
GRANT CONNECT ON DATABASE fixit TO fixit_auth_app, fixit_tickets_app;
COMMIT;
