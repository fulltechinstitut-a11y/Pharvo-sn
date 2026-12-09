-- S3 : groupes, affectations datées, rôles et permissions (ADR-0005).
-- Trois axes séparés (PRD §5) : le groupe organise, le rôle autorise, le compte signe.
-- Un groupe n'a aucun identifiant de connexion ni aucun droit. Rien n'est supprimé :
-- les groupes et rôles s'archivent, les affectations se clôturent par une date de fin.

-- Groupes (équipes, shifts) ---------------------------------------------------------------
CREATE TABLE groups (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants (id),
  name        text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 60),
  description text CHECK (description IS NULL OR length(description) <= 300),
  color       text CHECK (color IS NULL OR color ~ '^#[0-9a-fA-F]{6}$'),
  status      text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid NOT NULL,
  UNIQUE (tenant_id, id)
);
CREATE UNIQUE INDEX groups_active_name ON groups (tenant_id, lower(name)) WHERE status = 'active';

-- Affectations datées d'un membre à un groupe (A-04 → A-08) ------------------------------
CREATE TABLE group_memberships (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES tenants (id),
  group_id         uuid NOT NULL,
  user_id          uuid NOT NULL,
  -- Fonction opérationnelle (caissier, préparateur…) : descriptive, ne donne aucun droit.
  job_function     text CHECK (job_function IS NULL OR length(trim(job_function)) BETWEEN 1 AND 60),
  -- Responsable de groupe : suivi délégué, jamais de droit d'administration (A-06).
  is_lead          boolean NOT NULL DEFAULT false,
  -- Remplacement temporaire : la personne remplacée (A-08).
  replaces_user_id uuid,
  starts_at        timestamptz NOT NULL,
  ends_at          timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  created_by       uuid NOT NULL,
  ended_by         uuid,
  end_reason       text,
  FOREIGN KEY (tenant_id, group_id) REFERENCES groups (tenant_id, id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES users (tenant_id, id),
  FOREIGN KEY (tenant_id, replaces_user_id) REFERENCES users (tenant_id, id),
  CHECK (ends_at IS NULL OR ends_at >= starts_at),
  CHECK (replaces_user_id IS NULL OR (replaces_user_id <> user_id AND ends_at IS NOT NULL))
);
CREATE INDEX group_memberships_user ON group_memberships (tenant_id, user_id);
CREATE INDEX group_memberships_group ON group_memberships (tenant_id, group_id);

-- Rôles : copie modifiable des modèles ou rôles personnalisés (B-01, B-02) ----------------
CREATE TABLE roles (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES tenants (id),
  template_key text,
  name         text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 60),
  description  text CHECK (description IS NULL OR length(description) <= 300),
  -- Liste de permissions { module, action, scope, limits } validée par l'API (ADR-0005).
  permissions  jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(permissions) = 'array'),
  version      integer NOT NULL DEFAULT 1 CHECK (version > 0),
  status       text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  created_at   timestamptz NOT NULL DEFAULT now(),
  created_by   uuid NOT NULL,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   uuid NOT NULL,
  UNIQUE (tenant_id, id)
);
CREATE UNIQUE INDEX roles_active_name ON roles (tenant_id, lower(name)) WHERE status = 'active';

-- Attribution datée d'un rôle à un compte ------------------------------------------------
CREATE TABLE user_roles (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL REFERENCES tenants (id),
  user_id    uuid NOT NULL,
  role_id    uuid NOT NULL,
  starts_at  timestamptz NOT NULL,
  ends_at    timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid NOT NULL,
  ended_by   uuid,
  end_reason text,
  FOREIGN KEY (tenant_id, user_id) REFERENCES users (tenant_id, id),
  FOREIGN KEY (tenant_id, role_id) REFERENCES roles (tenant_id, id),
  CHECK (ends_at IS NULL OR ends_at >= starts_at)
);
CREATE INDEX user_roles_user ON user_roles (tenant_id, user_id);
CREATE INDEX user_roles_role ON user_roles (tenant_id, role_id);

-- Affectations : seule la clôture est permise, une affectation terminée est figée ---------
CREATE FUNCTION dated_assignment_close_only() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
DECLARE
  closing constant text[] := ARRAY['ends_at', 'ended_by', 'end_reason'];
BEGIN
  IF TG_OP <> 'UPDATE' THEN
    RAISE EXCEPTION 'Affectation datée : % interdit', TG_OP
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (to_jsonb(NEW) - closing) IS DISTINCT FROM (to_jsonb(OLD) - closing) THEN
    RAISE EXCEPTION 'Affectation datée : seule la date de fin peut être renseignée'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.ends_at IS NULL OR (OLD.ends_at IS NOT NULL AND OLD.ends_at <= now()) THEN
    RAISE EXCEPTION 'Affectation datée : une affectation terminée ne peut plus changer'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$;

CREATE FUNCTION no_delete() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  RAISE EXCEPTION '% interdit sur % : archiver au lieu de supprimer', TG_OP, TG_TABLE_NAME
    USING ERRCODE = 'insufficient_privilege';
END
$$;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['group_memberships', 'user_roles'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON %I
      FOR EACH ROW EXECUTE FUNCTION dated_assignment_close_only()', t || '_close_only', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['groups', 'roles', 'group_memberships', 'user_roles'] LOOP
    IF t IN ('groups', 'roles') THEN
      EXECUTE format('CREATE TRIGGER %I BEFORE DELETE ON %I
        FOR EACH ROW EXECUTE FUNCTION no_delete()', t || '_no_delete', t);
    END IF;
    EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON %I
      FOR EACH STATEMENT EXECUTE FUNCTION no_delete()', t || '_no_truncate', t);
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (tenant_id = current_tenant_id())
         WITH CHECK (tenant_id = current_tenant_id())', t);
  END LOOP;
END
$$;

GRANT SELECT, INSERT, UPDATE ON groups, group_memberships, roles, user_roles TO pharvo_app;
