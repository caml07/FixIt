-- Apply as the migration owner after Prisma Migrate; no passwords or LOGIN users in source.
-- Create separate LOGIN users outside Git and grant exactly one role to each.
BEGIN;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fixit_auth_runtime') THEN
    CREATE ROLE fixit_auth_runtime NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fixit_tickets_runtime') THEN
    CREATE ROLE fixit_tickets_runtime NOLOGIN;
  END IF;
END
$$;

GRANT USAGE ON SCHEMA auth TO fixit_auth_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON auth.users, auth.sessions TO fixit_auth_runtime;
REVOKE ALL PRIVILEGES ON auth.account_audit FROM fixit_auth_runtime;
GRANT SELECT, INSERT ON auth.account_audit TO fixit_auth_runtime;
GRANT USAGE ON SCHEMA tickets TO fixit_tickets_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA tickets TO fixit_tickets_runtime;

-- Remove earlier per-schema defaults granted by the executing owner.
ALTER DEFAULT PRIVILEGES IN SCHEMA auth
  REVOKE ALL PRIVILEGES ON TABLES FROM fixit_auth_runtime;
-- Tickets defaults are unchanged.
ALTER DEFAULT PRIVILEGES IN SCHEMA tickets
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO fixit_tickets_runtime;

DO $$
BEGIN
  IF has_any_column_privilege('fixit_auth_runtime', 'auth.account_audit', 'UPDATE') OR
     has_table_privilege('fixit_auth_runtime', 'auth.account_audit', 'DELETE') OR
     has_table_privilege('fixit_auth_runtime', 'auth.account_audit', 'TRUNCATE') OR
     has_table_privilege('fixit_auth_runtime', 'auth.account_audit', 'TRIGGER') THEN
    RAISE EXCEPTION 'Auth runtime retains audit modification privileges; review inherited roles and PUBLIC';
  END IF;
END
$$;
COMMIT;

-- Application credentials are provisioned separately with unique long secrets:
-- Provision LOGIN identities with unique secrets outside Git, then GRANT one runtime role.
-- Do not grant SUPERUSER, BYPASSRLS, CREATE, or migration ownership to runtime accounts.
