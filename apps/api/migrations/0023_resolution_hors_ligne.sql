-- S10, 2e lot : résolution au back-office des ventes hors-ligne en conflit ou rejetées
-- (PRD Epic H ; ADR-0024). Une personne habilitée (titulaire ou droit « Ventes hors-ligne —
-- Valider »), jamais l'auteur de la vente, enregistre la vente au nom du caissier ou la rejette
-- avec un motif. Une seule décision par vente, figée.

CREATE TABLE offline_sale_decisions (
  issue_id                 uuid PRIMARY KEY,
  tenant_id                uuid NOT NULL REFERENCES tenants (id),
  decision                 text NOT NULL CHECK (decision IN ('recorded', 'rejected')),
  reason                   text CHECK (reason IS NULL OR length(reason) BETWEEN 1 AND 300),
  -- Vente enregistrée (même identifiant que la vente du poste) et caisse qui la reçoit.
  sale_id                  uuid,
  cash_session_id          uuid,
  -- Régularisation d'entrée qui a couvert le manque de stock (conflit), s'il y en a eu une.
  adjustment_operation_id  uuid,
  decided_by               uuid NOT NULL,
  created_at               timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, issue_id),
  FOREIGN KEY (tenant_id, issue_id) REFERENCES offline_sale_issues (tenant_id, id),
  FOREIGN KEY (tenant_id, sale_id) REFERENCES sales (tenant_id, id),
  FOREIGN KEY (tenant_id, cash_session_id) REFERENCES cash_sessions (tenant_id, id),
  FOREIGN KEY (tenant_id, adjustment_operation_id) REFERENCES operations (tenant_id, id),
  FOREIGN KEY (tenant_id, decided_by) REFERENCES users (tenant_id, id),
  CHECK (
    (decision = 'recorded' AND sale_id = issue_id AND cash_session_id IS NOT NULL)
    OR (decision = 'rejected' AND sale_id IS NULL AND cash_session_id IS NULL
        AND adjustment_operation_id IS NULL AND reason IS NOT NULL)
  )
);
CREATE INDEX offline_sale_decisions_recent
  ON offline_sale_decisions (tenant_id, created_at DESC);

CREATE TRIGGER offline_sale_decisions_append_only BEFORE UPDATE OR DELETE
  ON offline_sale_decisions FOR EACH ROW EXECUTE FUNCTION append_only_row();
CREATE TRIGGER offline_sale_decisions_no_truncate BEFORE TRUNCATE
  ON offline_sale_decisions FOR EACH STATEMENT EXECUTE FUNCTION no_delete();
ALTER TABLE offline_sale_decisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE offline_sale_decisions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON offline_sale_decisions USING (tenant_id = current_tenant_id())
  WITH CHECK (tenant_id = current_tenant_id());

GRANT SELECT, INSERT ON offline_sale_decisions TO pharvo_app;
