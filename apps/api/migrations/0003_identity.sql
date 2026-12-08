-- S2 : comptes nominatifs, postes enregistrés, sessions révocables, journal des accès (ADR-0004).
-- Les tables de référentiel sont modifiables, mais chaque changement de statut est aussi
-- écrit dans le journal d'opérations (user.*, device.*) avec son auteur.

-- Comptes ---------------------------------------------------------------------------------
CREATE TABLE users (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES tenants (id),
  full_name        text NOT NULL CHECK (length(trim(full_name)) > 0),
  login            text NOT NULL CHECK (login ~ '^[a-z0-9._-]{3,40}$'),
  password_hash    text NOT NULL,
  pin_hash         text,
  -- Titulaire / gérant : MFA obligatoire, pas de connexion par PIN seul.
  is_owner         boolean NOT NULL DEFAULT false,
  status           text NOT NULL DEFAULT 'active'
                     CHECK (status IN ('active', 'suspended', 'disabled')),
  mfa_secret_enc   text,
  mfa_enabled_at   timestamptz,
  mfa_last_step    bigint,
  failed_attempts  integer NOT NULL DEFAULT 0,
  locked_until     timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  created_by       uuid,
  UNIQUE (tenant_id, login),
  UNIQUE (tenant_id, id)
);

-- Postes (caisse, back-office) autorisés à ouvrir une session -----------------------------
CREATE TABLE devices (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      uuid NOT NULL REFERENCES tenants (id),
  name           text NOT NULL CHECK (length(trim(name)) > 0),
  kind           text NOT NULL CHECK (kind IN ('pos', 'backoffice')),
  secret_hash    char(64) NOT NULL,
  status         text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
  registered_by  uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);

-- Sessions utilisateur (≠ sessions de caisse) ---------------------------------------------
CREATE TABLE auth_sessions (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants (id),
  user_id         uuid NOT NULL,
  device_id       uuid NOT NULL,
  token_hash      char(64) NOT NULL UNIQUE,
  method          text NOT NULL CHECK (method IN ('password', 'pin')),
  mfa_verified    boolean NOT NULL DEFAULT false,
  created_at      timestamptz NOT NULL DEFAULT now(),
  last_seen_at    timestamptz NOT NULL DEFAULT now(),
  expires_at      timestamptz NOT NULL,
  revoked_at      timestamptz,
  revoked_reason  text,
  FOREIGN KEY (tenant_id, user_id) REFERENCES users (tenant_id, id),
  FOREIGN KEY (tenant_id, device_id) REFERENCES devices (tenant_id, id)
);
CREATE INDEX auth_sessions_user_active ON auth_sessions (tenant_id, user_id)
  WHERE revoked_at IS NULL;

-- Journal des accès : connexions, échecs, révocations, refus d'autorisation (append-only) --
CREATE TABLE access_log (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id  uuid NOT NULL REFERENCES tenants (id),
  at         timestamptz NOT NULL DEFAULT now(),
  event      text NOT NULL,
  user_id    uuid,
  device_id  uuid,
  session_id uuid,
  ip         text,
  detail     jsonb NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX access_log_tenant_at ON access_log (tenant_id, at DESC);

CREATE FUNCTION access_log_append_only() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  RAISE EXCEPTION 'Journal des accès append-only : % interdit', TG_OP
    USING ERRCODE = 'insufficient_privilege';
END
$$;
CREATE TRIGGER access_log_no_update_delete
  BEFORE UPDATE OR DELETE ON access_log
  FOR EACH ROW EXECUTE FUNCTION access_log_append_only();
CREATE TRIGGER access_log_no_truncate
  BEFORE TRUNCATE ON access_log
  FOR EACH STATEMENT EXECUTE FUNCTION access_log_append_only();

-- Isolation des officines -----------------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['users', 'devices', 'auth_sessions', 'access_log'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (tenant_id = current_tenant_id())
         WITH CHECK (tenant_id = current_tenant_id())', t);
  END LOOP;
END
$$;

GRANT SELECT, INSERT, UPDATE ON users, devices, auth_sessions TO pharvo_app;
GRANT SELECT, INSERT ON access_log TO pharvo_app;
