-- S7 : caisse H24 (PRD Epic C, cahier des charges §3 et §9 ; ADR-0011).
-- Trois notions distinctes : la caisse (tiroir), la session de caisse (période de responsabilité
-- d'une personne, avec son fonds) et la session utilisateur (connexion, table auth_sessions).
-- Le fonds théorique n'est jamais stocké ni saisi : il est recalculé à partir des ventes.

-- Réglages de l'officine pour les postes de caisse -------------------------------------------
CREATE TABLE tenant_settings (
  tenant_id         uuid PRIMARY KEY REFERENCES tenants (id),
  -- Verrouillage automatique du poste après inactivité (C-07), en minutes.
  pos_lock_minutes  integer NOT NULL DEFAULT 10 CHECK (pos_lock_minutes BETWEEN 1 AND 60),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  updated_by        uuid
);

-- Caisses (tiroirs physiques ou logiques) ------------------------------------------------------
CREATE TABLE cash_drawers (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants (id),
  name        text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 40),
  status      text NOT NULL DEFAULT 'available'
                CHECK (status IN ('available', 'maintenance', 'blocked')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid,
  UNIQUE (tenant_id, id)
);
CREATE UNIQUE INDEX cash_drawers_name ON cash_drawers (tenant_id, lower(name));

-- Sessions de caisse ---------------------------------------------------------------------------
-- L'identifiant est celui de l'opération d'ouverture au journal (choisi par le poste).
CREATE TABLE cash_sessions (
  id                    uuid PRIMARY KEY REFERENCES operations (id),
  tenant_id             uuid NOT NULL REFERENCES tenants (id),
  drawer_id             uuid NOT NULL,
  -- Une session appartient à une seule personne responsable et à un seul poste.
  user_id               uuid NOT NULL,
  device_id             uuid NOT NULL,
  opened_at             timestamptz NOT NULL DEFAULT now(),
  opening_float_xof     bigint NOT NULL CHECK (opening_float_xof >= 0),
  opening_count         jsonb,
  status                text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  closed_at             timestamptz,
  close_operation_id    uuid,
  closing_counted_xof   bigint CHECK (closing_counted_xof IS NULL OR closing_counted_xof >= 0),
  closing_count         jsonb,
  -- Fonds théorique figé au moment de la fermeture (écart = compté − théorique).
  closing_expected_xof  bigint,
  closing_note          text CHECK (closing_note IS NULL OR length(closing_note) <= 300),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, drawer_id) REFERENCES cash_drawers (tenant_id, id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES users (tenant_id, id),
  FOREIGN KEY (tenant_id, device_id) REFERENCES devices (tenant_id, id),
  FOREIGN KEY (tenant_id, close_operation_id) REFERENCES operations (tenant_id, id),
  CHECK (
    (status = 'open' AND closed_at IS NULL AND close_operation_id IS NULL
      AND closing_counted_xof IS NULL AND closing_expected_xof IS NULL)
    OR (status = 'closed' AND closed_at IS NOT NULL AND close_operation_id IS NOT NULL
      AND closing_counted_xof IS NOT NULL AND closing_expected_xof IS NOT NULL)
  )
);
-- Une seule session ouverte par caisse et par personne.
CREATE UNIQUE INDEX cash_sessions_open_drawer ON cash_sessions (tenant_id, drawer_id)
  WHERE status = 'open';
CREATE UNIQUE INDEX cash_sessions_open_user ON cash_sessions (tenant_id, user_id)
  WHERE status = 'open';
CREATE INDEX cash_sessions_recent ON cash_sessions (tenant_id, opened_at DESC);

-- Une session ne change qu'une fois : de « ouverte » à « fermée ». Tout le reste est figé.
CREATE FUNCTION cash_session_close_only() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'open' OR NEW.status <> 'closed'
     OR NEW.id IS DISTINCT FROM OLD.id
     OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
     OR NEW.drawer_id IS DISTINCT FROM OLD.drawer_id
     OR NEW.user_id IS DISTINCT FROM OLD.user_id
     OR NEW.device_id IS DISTINCT FROM OLD.device_id
     OR NEW.opened_at IS DISTINCT FROM OLD.opened_at
     OR NEW.opening_float_xof IS DISTINCT FROM OLD.opening_float_xof
     OR NEW.opening_count IS DISTINCT FROM OLD.opening_count THEN
    RAISE EXCEPTION 'Session de caisse figée : seule la fermeture est permise'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER cash_sessions_close_only BEFORE UPDATE ON cash_sessions
  FOR EACH ROW EXECUTE FUNCTION cash_session_close_only();
CREATE TRIGGER cash_sessions_no_delete BEFORE DELETE ON cash_sessions
  FOR EACH ROW EXECUTE FUNCTION append_only_row();
CREATE TRIGGER cash_sessions_no_truncate BEFORE TRUNCATE ON cash_sessions
  FOR EACH STATEMENT EXECUTE FUNCTION no_delete();

-- Chaque vente est rattachée à la session de caisse de son auteur (anciennes ventes : vide).
ALTER TABLE sales ADD COLUMN cash_session_id uuid;
ALTER TABLE sales ADD CONSTRAINT sales_cash_session_fk
  FOREIGN KEY (tenant_id, cash_session_id) REFERENCES cash_sessions (tenant_id, id);
CREATE INDEX sales_cash_session ON sales (tenant_id, cash_session_id)
  WHERE cash_session_id IS NOT NULL;

-- Officines existantes : une première caisse, pour pouvoir ouvrir une session tout de suite.
INSERT INTO cash_drawers (tenant_id, name)
SELECT id, 'Caisse 1' FROM tenants;

-- Isolation par officine -----------------------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['tenant_settings', 'cash_drawers', 'cash_sessions'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (tenant_id = current_tenant_id())
         WITH CHECK (tenant_id = current_tenant_id())', t);
  END LOOP;
END
$$;
GRANT SELECT, INSERT, UPDATE ON tenant_settings, cash_drawers, cash_sessions TO pharvo_app;

