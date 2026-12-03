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

-- Reapply only to the two runtime group roles. Remove legacy table and
-- column grants before adding the explicit allowlist; never change PUBLIC or
-- another role automatically.
REVOKE ALL PRIVILEGES ON SCHEMA auth, tickets FROM fixit_auth_runtime, fixit_tickets_runtime;
REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA auth, tickets FROM fixit_auth_runtime, fixit_tickets_runtime;
DO $$
DECLARE t record;
BEGIN
  FOR t IN
    SELECT table_schema, table_name, string_agg(quote_ident(column_name), ', ' ORDER BY ordinal_position) AS cols
    FROM information_schema.columns
    WHERE table_schema IN ('auth', 'tickets')
    GROUP BY table_schema, table_name
  LOOP
    EXECUTE format('REVOKE ALL PRIVILEGES (%s) ON TABLE %I.%I FROM fixit_auth_runtime, fixit_tickets_runtime',
                   t.cols, t.table_schema, t.table_name);
  END LOOP;
END
$$;

GRANT USAGE ON SCHEMA auth TO fixit_auth_runtime;
REVOKE ALL ON FUNCTION auth.change_account_role(uuid,uuid,text,text) FROM PUBLIC, fixit_tickets_runtime;
GRANT EXECUTE ON FUNCTION auth.change_account_role(uuid,uuid,text,text) TO fixit_auth_runtime;
GRANT SELECT, INSERT ON auth.users, auth.sessions, auth.account_audit TO fixit_auth_runtime;
GRANT UPDATE (account_status, password_hash, temporary_expires_at, updated_at) ON auth.users TO fixit_auth_runtime;
GRANT UPDATE (last_seen_at, revoked_at) ON auth.sessions TO fixit_auth_runtime;

GRANT USAGE ON SCHEMA tickets TO fixit_tickets_runtime;
GRANT SELECT ON tickets.categories, tickets.support_tickets, tickets.ticket_timeline,
  tickets.ticket_attachments, tickets.outbox TO fixit_tickets_runtime;
GRANT INSERT ON tickets.support_tickets, tickets.ticket_timeline, tickets.ticket_attachments,
  tickets.outbox TO fixit_tickets_runtime;
-- PostgreSQL requires UPDATE on at least one column for SELECT FOR SHARE.
GRANT UPDATE (is_active) ON tickets.categories TO fixit_tickets_runtime;
GRANT UPDATE (assignee_id, category_code, title, description, location, equipment,
  status, reporter_urgency, effective_priority, version, updated_at)
  ON tickets.support_tickets TO fixit_tickets_runtime;
GRANT UPDATE (attempts, published_at) ON tickets.outbox TO fixit_tickets_runtime;

-- No automatic access to future tables created by the executing owner.
ALTER DEFAULT PRIVILEGES IN SCHEMA auth, tickets
  REVOKE ALL PRIVILEGES ON TABLES FROM fixit_auth_runtime, fixit_tickets_runtime;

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
-- Check effective privileges, including grants inherited from PUBLIC or
-- other roles. Fail rather than changing unrelated security principals.
DO $$
DECLARE
  t record;
  col record;
  r text;
  label text;
  can_read boolean;
  can_insert boolean;
  updates text[];
BEGIN
  FOREACH r IN ARRAY ARRAY['fixit_auth_runtime', 'fixit_tickets_runtime'] LOOP
    label := CASE WHEN r = 'fixit_auth_runtime' THEN 'Auth' ELSE 'Tickets' END;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r
        AND (rolcanlogin OR rolsuper OR rolcreaterole OR rolcreatedb OR rolbypassrls))
        OR has_schema_privilege(r, 'auth', 'CREATE')
        OR has_schema_privilege(r, 'tickets', 'CREATE')
        OR has_schema_privilege(r, CASE WHEN r = 'fixit_auth_runtime' THEN 'tickets' ELSE 'auth' END, 'USAGE') THEN
      RAISE EXCEPTION '% runtime retains unexpected privileges', label;
    END IF;
    FOR t IN SELECT c.oid, n.nspname AS ns, c.relname AS name
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname IN ('auth','tickets') AND c.relkind IN ('r','p','v','m','f')
    LOOP
      can_read := (r = 'fixit_auth_runtime' AND t.ns = 'auth' AND t.name IN ('users','sessions','account_audit'))
        OR (r = 'fixit_tickets_runtime' AND t.ns = 'tickets' AND t.name IN
          ('categories','support_tickets','ticket_timeline','ticket_attachments','outbox'));
      can_insert := can_read AND t.name <> 'categories';
      updates := CASE
        WHEN r = 'fixit_auth_runtime' AND t.ns = 'auth' AND t.name = 'users'
          THEN ARRAY['account_status','password_hash','temporary_expires_at','updated_at']
        WHEN r = 'fixit_auth_runtime' AND t.ns = 'auth' AND t.name = 'sessions'
          THEN ARRAY['last_seen_at','revoked_at']
        WHEN r = 'fixit_tickets_runtime' AND t.ns = 'tickets' AND t.name = 'categories'
          THEN ARRAY['is_active']
        WHEN r = 'fixit_tickets_runtime' AND t.ns = 'tickets' AND t.name = 'support_tickets'
          THEN ARRAY['assignee_id','category_code','title','description','location','equipment',
            'status','reporter_urgency','effective_priority','version','updated_at']
        WHEN r = 'fixit_tickets_runtime' AND t.ns = 'tickets' AND t.name = 'outbox'
          THEN ARRAY['attempts','published_at']
        ELSE ARRAY[]::text[] END;
      IF (NOT can_read AND has_any_column_privilege(r,t.oid,'SELECT'))
        OR (NOT can_insert AND has_any_column_privilege(r,t.oid,'INSERT'))
        OR has_table_privilege(r,t.oid,'UPDATE,DELETE,TRUNCATE,TRIGGER,MAINTAIN')
        OR has_any_column_privilege(r,t.oid,'REFERENCES') THEN
        RAISE EXCEPTION '% runtime retains unexpected privileges on %.%', label,t.ns,t.name;
      END IF;
      FOR col IN SELECT attnum, attname FROM pg_attribute
        WHERE attrelid = t.oid AND attnum > 0 AND NOT attisdropped
      LOOP
        IF NOT col.attname::text = ANY(updates) AND has_column_privilege(r,t.oid,col.attnum,'UPDATE') THEN
          RAISE EXCEPTION '% runtime retains unexpected privileges on %.%.%', label,t.ns,t.name,col.attname;
        END IF;
      END LOOP;
    END LOOP;
  END LOOP;
END
$$;
COMMIT;

-- Application credentials are provisioned separately with unique long secrets:
-- Provision LOGIN identities with unique secrets outside Git, then GRANT one runtime role.
-- Do not grant SUPERUSER, BYPASSRLS, CREATE, or migration ownership to runtime accounts.
