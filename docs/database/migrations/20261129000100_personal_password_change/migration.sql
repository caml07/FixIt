ALTER TABLE auth.account_audit DROP CONSTRAINT account_audit_action_check;
ALTER TABLE auth.account_audit ADD CONSTRAINT account_audit_action_check
  CHECK (action IN ('BOOTSTRAPPED', 'CREATED', 'PASSWORD_ACTIVATED', 'PASSWORD_CHANGED', 'PASSWORD_RESET', 'DISABLED', 'REACTIVATED', 'ROLE_CHANGED'));
