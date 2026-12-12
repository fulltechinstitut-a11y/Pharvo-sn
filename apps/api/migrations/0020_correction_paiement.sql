-- S9 : correction du moyen de paiement d'un ticket (PRD Epic E ; ADR-0021).
-- Le paiement d'origine (sale_payments) reste figé : la correction est une ligne de plus qui
-- déplace un montant d'un moyen vers un autre. Toutes les lectures passent par la vue
-- sale_payments_effective (paiement d'origine + corrections). Le crédit client est exclu.

ALTER TABLE tenant_settings ADD COLUMN payment_correction_settings jsonb NOT NULL
  DEFAULT '{}'::jsonb CHECK (jsonb_typeof(payment_correction_settings) = 'object');

CREATE TABLE sale_payment_corrections (
  id               uuid PRIMARY KEY REFERENCES operations (id),
  tenant_id        uuid NOT NULL REFERENCES tenants (id),
  sale_id          uuid NOT NULL,
  -- Session de caisse du ticket, encore ouverte au moment de la correction.
  cash_session_id  uuid NOT NULL,
  from_method      text NOT NULL CHECK (from_method IN ('cash', 'wave', 'orange_money', 'card')),
  to_method        text NOT NULL CHECK (to_method IN ('cash', 'wave', 'orange_money', 'card')),
  amount_xof       bigint NOT NULL CHECK (amount_xof > 0),
  reference        text CHECK (reference IS NULL OR length(reference) <= 60),
  reason           text NOT NULL CHECK (length(reason) BETWEEN 2 AND 60),
  comment          text CHECK (comment IS NULL OR length(comment) <= 280),
  created_by       uuid NOT NULL,
  -- Validation sur place quand les espèces baissent : jamais l'auteur lui-même.
  approved_by      uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, sale_id) REFERENCES sales (tenant_id, id),
  FOREIGN KEY (tenant_id, cash_session_id) REFERENCES cash_sessions (tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES users (tenant_id, id),
  FOREIGN KEY (tenant_id, approved_by) REFERENCES users (tenant_id, id),
  CHECK (from_method <> to_method),
  CHECK (to_method NOT IN ('wave', 'orange_money') OR length(trim(reference)) > 0),
  CHECK (approved_by IS NULL OR approved_by <> created_by)
);
CREATE INDEX sale_payment_corrections_sale ON sale_payment_corrections (tenant_id, sale_id);
CREATE INDEX sale_payment_corrections_recent
  ON sale_payment_corrections (tenant_id, created_at DESC);

CREATE TRIGGER sale_payment_corrections_append_only BEFORE UPDATE OR DELETE
  ON sale_payment_corrections FOR EACH ROW EXECUTE FUNCTION append_only_row();
CREATE TRIGGER sale_payment_corrections_no_truncate BEFORE TRUNCATE
  ON sale_payment_corrections FOR EACH STATEMENT EXECUTE FUNCTION no_delete();
ALTER TABLE sale_payment_corrections ENABLE ROW LEVEL SECURITY;
ALTER TABLE sale_payment_corrections FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON sale_payment_corrections
  USING (tenant_id = current_tenant_id()) WITH CHECK (tenant_id = current_tenant_id());

GRANT SELECT, INSERT ON sale_payment_corrections TO pharvo_app;

-- Paiements tels qu'ils valent après corrections (RLS des tables appliquée à l'appelant).
CREATE VIEW sale_payments_effective WITH (security_invoker = true) AS
SELECT tenant_id, sale_id, method, sum(amount_xof)::bigint AS amount_xof,
       string_agg(DISTINCT reference, ' / ') AS reference
FROM (
  SELECT tenant_id, sale_id, method, amount_xof, reference FROM sale_payments
  UNION ALL
  SELECT tenant_id, sale_id, from_method, -amount_xof, NULL FROM sale_payment_corrections
  UNION ALL
  SELECT tenant_id, sale_id, to_method, amount_xof, reference FROM sale_payment_corrections
) p
GROUP BY tenant_id, sale_id, method
HAVING sum(amount_xof) <> 0;

GRANT SELECT ON sale_payments_effective TO pharvo_app;
