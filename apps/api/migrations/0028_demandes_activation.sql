-- Demandes d'inscription à cinq statuts, activation par lien et connexion par e-mail (ADR-0032).
-- Migration qui ajoute : aucune donnée existante n'est supprimée, aucun compte n'est à recréer.

-- Demandes -----------------------------------------------------------------------------------
-- Les anciennes contraintes sur le statut (trois valeurs, officine créée dès la validation) sont
-- remplacées ; leurs noms sont ceux générés par PostgreSQL, on les retrouve par leur contenu.
DO $$
DECLARE c record;
BEGIN
  FOR c IN SELECT conname FROM pg_constraint
           WHERE conrelid = 'signup_requests'::regclass AND contype = 'c'
             AND pg_get_constraintdef(oid) LIKE '%status%' LOOP
    EXECUTE format('ALTER TABLE signup_requests DROP CONSTRAINT %I', c.conname);
  END LOOP;
END
$$;

ALTER TABLE signup_requests
  ADD COLUMN license_number text CHECK (license_number IS NULL OR length(license_number) BETWEEN 2 AND 60),
  ADD COLUMN activated_at timestamptz,
  ALTER COLUMN owner_login DROP NOT NULL;
-- Demandes validées avant cette version : l'officine existe déjà, il n'y a rien à activer.
UPDATE signup_requests SET activated_at = decided_at WHERE status = 'approved';
-- Réservations laissées par une validation interrompue (ancien fonctionnement).
UPDATE signup_requests SET decided_at = NULL, decided_by = NULL WHERE status = 'pending';

ALTER TABLE signup_requests
  ADD CONSTRAINT signup_requests_status CHECK
    (status IN ('pending', 'in_review', 'info_requested', 'approved', 'rejected')),
  ADD CONSTRAINT signup_requests_decided CHECK
    (status NOT IN ('approved', 'rejected') OR (decided_at IS NOT NULL AND decided_by IS NOT NULL)),
  ADD CONSTRAINT signup_requests_activated CHECK
    ((activated_at IS NULL) = (tenant_id IS NULL) AND (activated_at IS NULL OR status = 'approved')),
  ADD CONSTRAINT signup_requests_reason CHECK
    (status NOT IN ('rejected', 'info_requested') OR length(trim(decision_reason)) >= 3);

-- Une seule demande ouverte (ou validée mais pas encore activée) par adresse e-mail.
DROP INDEX signup_requests_pending_email;
CREATE UNIQUE INDEX signup_requests_open_email ON signup_requests (email)
  WHERE status IN ('pending', 'in_review', 'info_requested')
     OR (status = 'approved' AND activated_at IS NULL);

-- Comptes : prénom, nom, e-mail vérifié ---------------------------------------------------------
-- full_name reste le nom affiché et imprimé ; login reste l'identifiant du poste de caisse.
ALTER TABLE users
  ADD COLUMN first_name text CHECK (first_name IS NULL OR length(trim(first_name)) BETWEEN 1 AND 60),
  ADD COLUMN last_name text CHECK (last_name IS NULL OR length(trim(last_name)) BETWEEN 1 AND 60),
  ADD COLUMN email text CHECK (email = lower(trim(email)) AND length(email) BETWEEN 5 AND 120),
  ADD COLUMN email_verified_at timestamptz,
  -- Une adresse n'est inscrite sur un compte qu'une fois vérifiée.
  ADD CONSTRAINT users_email_verified CHECK ((email IS NULL) = (email_verified_at IS NULL));
-- Une adresse désigne un seul compte, toutes officines confondues.
CREATE UNIQUE INDEX users_email ON users (email) WHERE email IS NOT NULL;

-- Liens envoyés par e-mail : usage unique, durée limitée, seule l'empreinte est stockée -------------
-- Table de plateforme, sans droit pour le rôle des officines. Jamais sauvegardée.
CREATE TABLE account_tokens (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  purpose    text NOT NULL CHECK (purpose IN ('activation', 'email', 'password')),
  token_hash char(64) NOT NULL UNIQUE,
  email      text NOT NULL,
  signup_id  uuid,
  tenant_id  uuid REFERENCES tenants (id),
  user_id    uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  used_at    timestamptz,
  FOREIGN KEY (tenant_id, user_id) REFERENCES users (tenant_id, id),
  CHECK ((purpose = 'activation') = (signup_id IS NOT NULL)),
  CHECK ((purpose = 'activation') = (user_id IS NULL)),
  CHECK ((tenant_id IS NULL) = (user_id IS NULL))
);
CREATE INDEX account_tokens_subject ON account_tokens (purpose, coalesce(signup_id, user_id))
  WHERE used_at IS NULL;
ALTER TABLE account_tokens ENABLE ROW LEVEL SECURITY;

-- Appareils où le titulaire a déjà donné son code à 6 chiffres (30 jours) ---------------------------
CREATE TABLE trusted_devices (
  tenant_id     uuid NOT NULL REFERENCES tenants (id),
  user_id       uuid NOT NULL,
  device_id     uuid NOT NULL,
  trusted_until timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, user_id, device_id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES users (tenant_id, id),
  FOREIGN KEY (tenant_id, device_id) REFERENCES devices (tenant_id, id)
);
ALTER TABLE trusted_devices ENABLE ROW LEVEL SECURITY;
ALTER TABLE trusted_devices FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON trusted_devices USING (tenant_id = current_tenant_id())
  WITH CHECK (tenant_id = current_tenant_id());
GRANT SELECT, INSERT, UPDATE ON trusted_devices TO pharvo_app;
