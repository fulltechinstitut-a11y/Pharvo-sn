-- S9 : entrées, sorties et dépôts de caisse (PRD Epic E, B-04 ; ADR-0020).
-- Un mouvement appartient à la session de caisse ouverte de son auteur, sur son poste. Il entre
-- dans le fonds théorique (entrée : +, sortie et dépôt : −). Au-delà du seuil, une sortie ou un
-- dépôt porte le nom de la personne qui l'a validé sur place. Tout est figé.

ALTER TABLE tenant_settings ADD COLUMN cash_movement_settings jsonb NOT NULL DEFAULT '{}'::jsonb
  CHECK (jsonb_typeof(cash_movement_settings) = 'object');

CREATE TABLE cash_movements (
  id               uuid PRIMARY KEY REFERENCES operations (id),
  tenant_id        uuid NOT NULL REFERENCES tenants (id),
  cash_session_id  uuid NOT NULL,
  kind             text NOT NULL CHECK (kind IN ('in', 'out', 'deposit')),
  amount_xof       bigint NOT NULL CHECK (amount_xof > 0),
  reason           text NOT NULL CHECK (length(reason) BETWEEN 2 AND 60),
  comment          text CHECK (comment IS NULL OR length(comment) <= 280),
  created_by       uuid NOT NULL,
  -- Seconde validation sur place, quand la règle l'exigeait : jamais l'auteur lui-même.
  approved_by      uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, cash_session_id) REFERENCES cash_sessions (tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES users (tenant_id, id),
  FOREIGN KEY (tenant_id, approved_by) REFERENCES users (tenant_id, id),
  CHECK (approved_by IS NULL OR approved_by <> created_by),
  CHECK (kind <> 'in' OR approved_by IS NULL)
);
CREATE INDEX cash_movements_session ON cash_movements (tenant_id, cash_session_id);
CREATE INDEX cash_movements_recent ON cash_movements (tenant_id, created_at DESC);

CREATE TRIGGER cash_movements_append_only BEFORE UPDATE OR DELETE ON cash_movements
  FOR EACH ROW EXECUTE FUNCTION append_only_row();
CREATE TRIGGER cash_movements_no_truncate BEFORE TRUNCATE ON cash_movements
  FOR EACH STATEMENT EXECUTE FUNCTION no_delete();
ALTER TABLE cash_movements ENABLE ROW LEVEL SECURITY;
ALTER TABLE cash_movements FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON cash_movements USING (tenant_id = current_tenant_id())
  WITH CHECK (tenant_id = current_tenant_id());

GRANT SELECT, INSERT ON cash_movements TO pharvo_app;
