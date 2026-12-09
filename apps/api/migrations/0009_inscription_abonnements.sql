-- Inscription des officines, abonnements et espace d'administration PHARVO (ADR-0010).
-- Ces tables appartiennent à la plateforme, pas à une officine : le rôle applicatif des
-- officines (pharvo_app) n'y a aucun accès, sauf la lecture de l'abonnement de sa propre
-- officine (blocage d'accès à la fin de l'essai).

-- Comptes de l'équipe PHARVO ----------------------------------------------------------------
CREATE TABLE platform_admins (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email                text NOT NULL CHECK (email = lower(trim(email)) AND length(email) BETWEEN 5 AND 120),
  full_name            text NOT NULL CHECK (length(trim(full_name)) BETWEEN 2 AND 120),
  password_hash        text NOT NULL,
  must_change_password boolean NOT NULL DEFAULT true,
  mfa_secret_enc       text,
  mfa_enabled_at       timestamptz,
  mfa_last_step        bigint,
  failed_attempts      integer NOT NULL DEFAULT 0,
  locked_until         timestamptz,
  status               text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  created_at           timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX platform_admins_email ON platform_admins (email);

CREATE TABLE platform_sessions (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_id     uuid NOT NULL REFERENCES platform_admins (id),
  token_hash   char(64) NOT NULL UNIQUE,
  mfa_verified boolean NOT NULL DEFAULT false,
  ip           text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  expires_at   timestamptz NOT NULL,
  revoked_at   timestamptz
);

-- Journal des actions de l'équipe PHARVO : ajout seul -----------------------------------------
CREATE TABLE platform_audit (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  admin_id   uuid REFERENCES platform_admins (id),
  event      text NOT NULL,
  target_id  uuid,
  detail     jsonb NOT NULL DEFAULT '{}'::jsonb,
  ip         text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX platform_audit_recent ON platform_audit (created_at DESC);
CREATE TRIGGER platform_audit_append_only BEFORE UPDATE OR DELETE ON platform_audit
  FOR EACH ROW EXECUTE FUNCTION append_only_row();
CREATE TRIGGER platform_audit_no_truncate BEFORE TRUNCATE ON platform_audit
  FOR EACH STATEMENT EXECUTE FUNCTION no_delete();

-- Demandes d'inscription ----------------------------------------------------------------------
CREATE TABLE signup_requests (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  pharmacy_name   text NOT NULL CHECK (length(trim(pharmacy_name)) BETWEEN 3 AND 120),
  city            text NOT NULL CHECK (length(trim(city)) BETWEEN 2 AND 80),
  address         text CHECK (address IS NULL OR length(address) <= 200),
  owner_full_name text NOT NULL CHECK (length(trim(owner_full_name)) BETWEEN 3 AND 120),
  email           text NOT NULL CHECK (email = lower(trim(email))),
  phone           text NOT NULL CHECK (length(phone) BETWEEN 9 AND 20),
  owner_login     text NOT NULL CHECK (owner_login = lower(owner_login)),
  plan            text NOT NULL CHECK (plan IN ('comptoir', 'dispensation', 'garde', 'reseau')),
  message         text CHECK (message IS NULL OR length(message) <= 1000),
  ip              text,
  status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  created_at      timestamptz NOT NULL DEFAULT now(),
  decided_at      timestamptz,
  decided_by      uuid REFERENCES platform_admins (id),
  decision_reason text CHECK (decision_reason IS NULL OR length(decision_reason) <= 500),
  tenant_id       uuid REFERENCES tenants (id),
  CHECK (status = 'pending' OR (decided_at IS NOT NULL AND decided_by IS NOT NULL)),
  CHECK (status <> 'approved' OR tenant_id IS NOT NULL),
  CHECK (status <> 'rejected' OR length(trim(decision_reason)) >= 3)
);
-- Une seule demande en attente par adresse e-mail.
CREATE UNIQUE INDEX signup_requests_pending_email
  ON signup_requests (email) WHERE status = 'pending';
CREATE INDEX signup_requests_recent ON signup_requests (status, created_at DESC);
CREATE INDEX signup_requests_ip ON signup_requests (ip, created_at DESC);
CREATE TRIGGER signup_requests_no_delete BEFORE DELETE ON signup_requests
  FOR EACH ROW EXECUTE FUNCTION no_delete();

-- Abonnement courant de chaque officine, et son historique ---------------------------------
-- Une officine sans ligne d'abonnement (créée avant l'inscription en ligne : pilotes) n'est pas
-- bloquée ; l'équipe PHARVO peut lui attribuer un abonnement depuis l'administration.
CREATE TABLE subscriptions (
  tenant_id     uuid PRIMARY KEY REFERENCES tenants (id),
  plan          text NOT NULL CHECK (plan IN ('comptoir', 'dispensation', 'garde', 'reseau')),
  status        text NOT NULL CHECK (status IN ('trial', 'active', 'suspended')),
  trial_ends_at timestamptz,
  paid_until    date,
  -- Statut à rétablir à la levée d'une suspension.
  resume_status text CHECK (resume_status IS NULL OR resume_status IN ('trial', 'active')),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CHECK (status <> 'trial' OR trial_ends_at IS NOT NULL)
);

CREATE TABLE subscription_events (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id  uuid NOT NULL REFERENCES tenants (id),
  admin_id   uuid REFERENCES platform_admins (id),
  event      text NOT NULL,
  detail     jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX subscription_events_tenant ON subscription_events (tenant_id, created_at DESC);
CREATE TRIGGER subscription_events_append_only BEFORE UPDATE OR DELETE ON subscription_events
  FOR EACH ROW EXECUTE FUNCTION append_only_row();

-- Une officine lit son propre abonnement, rien d'autre. RLS activée sans FORCE : la connexion
-- de plateforme (propriétaire des tables) n'y est pas soumise, comme pour la table tenants.
ALTER TABLE subscriptions ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_read ON subscriptions FOR SELECT USING (tenant_id = current_tenant_id());
GRANT SELECT ON subscriptions TO pharvo_app;
