-- Apply only to the isolated pilot database as its owner, never as the web process.
BEGIN;
SET LOCAL search_path = public, pg_temp;
CREATE TABLE IF NOT EXISTS wfc_pilot_identities (
  tenant_id uuid NOT NULL,
  object_id uuid NOT NULL,
  user_id uuid NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  enabled boolean NOT NULL DEFAULT false,
  generation uuid NOT NULL DEFAULT gen_random_uuid(),
  PRIMARY KEY (tenant_id, object_id)
);

CREATE OR REPLACE FUNCTION wfc_pilot_identity_change() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF (NEW.tenant_id, NEW.object_id, NEW.user_id) IS DISTINCT FROM
     (OLD.tenant_id, OLD.object_id, OLD.user_id) THEN
    RAISE EXCEPTION 'Immutable pilot identity';
  END IF;
  NEW.generation := gen_random_uuid();
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS wfc_pilot_identity_changed ON wfc_pilot_identities;
CREATE TRIGGER wfc_pilot_identity_changed BEFORE UPDATE ON wfc_pilot_identities
FOR EACH ROW EXECUTE FUNCTION wfc_pilot_identity_change();

-- Operator-only, idempotent provisioning. Never match or take over an email account.
CREATE OR REPLACE FUNCTION wfc_pilot_provision(tenant uuid, employee uuid)
RETURNS uuid LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE local_id uuid;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(tenant::text || employee::text,0));
  SELECT user_id INTO local_id FROM wfc_pilot_identities
    WHERE tenant_id=tenant AND object_id=employee;
  IF FOUND THEN RETURN local_id; END IF;
  local_id := gen_random_uuid();
  INSERT INTO users (id,email,password_hash,is_admin,role)
    VALUES (local_id,local_id::text || '@pilot.invalid','!external-only',false,'basic');
  INSERT INTO wfc_pilot_identities(tenant_id,object_id,user_id)
    VALUES(tenant,employee,local_id);
  RETURN local_id;
END $$;
REVOKE ALL ON FUNCTION wfc_pilot_provision(uuid,uuid) FROM PUBLIC;
-- Invalidate every existing session, including on other pilot processes.
-- The version update is part of the authority-changing transaction. A rollback
-- also rolls back the version. Only linked accounts are affected.
CREATE OR REPLACE FUNCTION public.wfc_pilot_revoke_changed_scope() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF TG_OP = 'TRUNCATE' THEN
    UPDATE public.wfc_pilot_identities SET generation = gen_random_uuid();
  ELSIF TG_TABLE_NAME = 'users' THEN
    UPDATE public.wfc_pilot_identities SET generation = gen_random_uuid() WHERE user_id = OLD.id;
  ELSIF TG_OP = 'DELETE' THEN
    UPDATE public.wfc_pilot_identities SET generation = gen_random_uuid() WHERE user_id = OLD.user_id;
  ELSIF TG_OP = 'INSERT' THEN
    UPDATE public.wfc_pilot_identities SET generation = gen_random_uuid() WHERE user_id = NEW.user_id;
  ELSIF (OLD.user_id, OLD.project_id) IS DISTINCT FROM (NEW.user_id, NEW.project_id) THEN
    UPDATE public.wfc_pilot_identities SET generation = gen_random_uuid() WHERE user_id IN (OLD.user_id, NEW.user_id);
  END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.wfc_pilot_revoke_changed_scope() FROM PUBLIC;

DROP TRIGGER IF EXISTS wfc_pilot_role_changed ON public.users;
CREATE TRIGGER wfc_pilot_role_changed AFTER UPDATE OF role, is_admin ON public.users
FOR EACH ROW WHEN (OLD.role IS DISTINCT FROM NEW.role OR OLD.is_admin IS DISTINCT FROM NEW.is_admin)
EXECUTE FUNCTION public.wfc_pilot_revoke_changed_scope();

DROP TRIGGER IF EXISTS wfc_pilot_assignment_changed ON public.user_project_access;
CREATE TRIGGER wfc_pilot_assignment_changed AFTER INSERT OR UPDATE OR DELETE ON public.user_project_access
FOR EACH ROW EXECUTE FUNCTION public.wfc_pilot_revoke_changed_scope();

DROP TRIGGER IF EXISTS wfc_pilot_assignments_cleared ON public.user_project_access;
CREATE TRIGGER wfc_pilot_assignments_cleared AFTER TRUNCATE ON public.user_project_access
FOR EACH STATEMENT EXECUTE FUNCTION public.wfc_pilot_revoke_changed_scope();
COMMIT;
