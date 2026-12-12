-- S10 : vente hors-ligne et synchronisation (PRD Epic H ; ADR-0023).
-- Une vente faite sans Internet est envoyée plus tard par le poste, au nom de la personne qui
-- a vendu. Elle garde son identifiant (idempotence) et son heure locale. Si elle ne peut plus
-- être enregistrée (dernier article vendu ailleurs, compte désactivé…), le serveur la garde en
-- « conflit » ou « rejetée » : jamais de résolution silencieuse.

-- Heure de la vente sur le poste, quand elle a été faite hors-ligne.
ALTER TABLE sales ADD COLUMN offline_at timestamptz;

CREATE TABLE offline_sale_issues (
  -- Identifiant de la vente choisi par le poste : un renvoi retrouve la même ligne.
  id                 uuid PRIMARY KEY,
  tenant_id          uuid NOT NULL REFERENCES tenants (id),
  device_id          uuid NOT NULL,
  user_id            uuid NOT NULL,
  status             text NOT NULL CHECK (status IN ('conflict', 'rejected')),
  code               text NOT NULL CHECK (length(code) BETWEEN 1 AND 60),
  message            text NOT NULL CHECK (length(message) BETWEEN 1 AND 500),
  -- La vente telle que saisie au poste (sans secret : aucune validation hors-ligne).
  payload            jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object'),
  client_created_at  timestamptz NOT NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, device_id) REFERENCES devices (tenant_id, id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES users (tenant_id, id)
);
CREATE INDEX offline_sale_issues_recent ON offline_sale_issues (tenant_id, created_at DESC);

CREATE TRIGGER offline_sale_issues_append_only BEFORE UPDATE OR DELETE ON offline_sale_issues
  FOR EACH ROW EXECUTE FUNCTION append_only_row();
CREATE TRIGGER offline_sale_issues_no_truncate BEFORE TRUNCATE ON offline_sale_issues
  FOR EACH STATEMENT EXECUTE FUNCTION no_delete();
ALTER TABLE offline_sale_issues ENABLE ROW LEVEL SECURITY;
ALTER TABLE offline_sale_issues FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON offline_sale_issues USING (tenant_id = current_tenant_id())
  WITH CHECK (tenant_id = current_tenant_id());

GRANT SELECT, INSERT ON offline_sale_issues TO pharvo_app;
