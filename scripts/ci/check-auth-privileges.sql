-- Runs only against the disposable CI database, after runtime roles are applied.
BEGIN;
CREATE TABLE auth.future_privilege_test (id integer);
INSERT INTO auth.users (id, email, display_name, role, account_status, password_hash)
VALUES ('11111111-1111-4111-8111-111111111111', 'privileges@example.invalid',
        'Synthetic', 'REPORTER', 'ACTIVE', 'synthetic-hash');

SET LOCAL ROLE fixit_ci_auth;
INSERT INTO auth.account_audit (id, subject_user_id, action)
VALUES ('22222222-2222-4222-8222-222222222222',
        '11111111-1111-4111-8111-111111111111', 'CREATED');

DO $$
BEGIN
  BEGIN
    UPDATE auth.account_audit SET reason = 'not permitted'
      WHERE id = '22222222-2222-4222-8222-222222222222';
    RAISE EXCEPTION 'Auth runtime can modify audit records';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    DELETE FROM auth.account_audit
      WHERE id = '22222222-2222-4222-8222-222222222222';
    RAISE EXCEPTION 'Auth runtime can delete audit records';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    TRUNCATE auth.account_audit;
    RAISE EXCEPTION 'Auth runtime can truncate audit records';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END
$$;
RESET ROLE;

DO $$
BEGIN
  IF NOT has_table_privilege('fixit_ci_auth', 'auth.account_audit', 'SELECT') OR
     has_table_privilege('fixit_ci_auth', 'auth.future_privilege_test', 'SELECT') OR
     has_table_privilege('fixit_ci_auth', 'auth.future_privilege_test', 'UPDATE') OR
     has_table_privilege('fixit_ci_auth', 'tickets.support_tickets', 'SELECT') OR
     has_table_privilege('fixit_tickets_runtime', 'tickets.support_tickets', 'DELETE')
     OR has_column_privilege('fixit_ci_auth', 'auth.users', 'role', 'UPDATE')
     OR has_table_privilege('fixit_ci_auth', 'auth.users', 'DELETE') THEN
    RAISE EXCEPTION 'Unexpected Auth runtime privileges';
  END IF;
END
$$;
ROLLBACK;
