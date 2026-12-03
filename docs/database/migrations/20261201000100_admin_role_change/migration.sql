BEGIN;
-- Expose a narrow mutation rather than granting UPDATE(role) or cross-schema SELECT.
CREATE FUNCTION auth.change_account_role(p_actor uuid, p_subject uuid, p_expected text, p_role text)
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $$
DECLARE old_role text; old_status text;
BEGIN
  IF p_expected IS NULL OR p_role IS NULL OR p_expected NOT IN ('REPORTER','SUPPORT_AGENT')
     OR p_role NOT IN ('REPORTER','SUPPORT_AGENT') THEN RETURN 'INVALID_INPUT'; END IF;
  IF NOT EXISTS (SELECT 1 FROM auth.users WHERE id=p_actor AND role='ADMIN' AND account_status='ACTIVE')
     THEN RETURN 'FORBIDDEN'; END IF;
  SELECT role, account_status INTO old_role, old_status FROM auth.users WHERE id=p_subject FOR UPDATE;
  IF NOT FOUND THEN RETURN 'NOT_FOUND'; END IF;
  IF old_role='ADMIN' THEN RETURN 'FORBIDDEN'; END IF;
  IF old_status='DISABLED' THEN RETURN 'DISABLED'; END IF;
  IF old_role<>p_expected THEN RETURN 'STATE_CHANGED'; END IF;
  IF old_role=p_role THEN RETURN 'OK'; END IF;
  IF old_role='SUPPORT_AGENT' AND EXISTS (
    SELECT 1 FROM tickets.support_tickets WHERE assignee_id=p_subject AND status IN ('ASSIGNED','IN_PROGRESS')
  ) THEN RETURN 'ACTIVE_ASSIGNMENTS'; END IF;
  UPDATE auth.users SET role=p_role, updated_at=now() WHERE id=p_subject;
  UPDATE auth.sessions SET revoked_at=now() WHERE user_id=p_subject AND revoked_at IS NULL;
  INSERT INTO auth.account_audit(subject_user_id,actor_user_id,action,reason)
    VALUES(p_subject,p_actor,'ROLE_CHANGED',old_role||' -> '||p_role);
  RETURN 'OK';
END;
$$;
REVOKE ALL ON FUNCTION auth.change_account_role(uuid,uuid,text,text) FROM PUBLIC;
COMMIT;
