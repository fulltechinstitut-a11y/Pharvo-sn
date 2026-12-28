-- Registre des ventes (ADR-0035) : l'équivalent du cahier papier, tenu par qui gère une caisse.
-- Il sert au contrôle : une ligne ne crée ni vente, ni encaissement, ni mouvement de stock.
-- Une ligne ne se modifie pas et ne se supprime pas : elle s'annule une fois, avec un motif.

CREATE TABLE sales_register_entries (
  id              uuid PRIMARY KEY REFERENCES operations (id),
  tenant_id       uuid NOT NULL REFERENCES tenants (id),
  entry_day       date NOT NULL,
  customer_name   text CHECK (customer_name IS NULL OR length(customer_name) BETWEEN 2 AND 120),
  customer_phone  text CHECK (customer_phone IS NULL OR length(customer_phone) BETWEEN 7 AND 20),
  items           text NOT NULL CHECK (length(trim(items)) BETWEEN 2 AND 500),
  amount_xof      bigint NOT NULL CHECK (amount_xof > 0),
  payment_method  text NOT NULL
                    CHECK (payment_method IN ('cash', 'wave', 'orange_money', 'card', 'credit')),
  -- Numéro de ticket recopié, s'il existe : rapproché à la lecture, jamais imposé.
  sale_no         bigint CHECK (sale_no IS NULL OR sale_no > 0),
  created_by      uuid NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  cancelled_at    timestamptz,
  cancelled_by    uuid,
  cancel_reason   text,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES users (tenant_id, id),
  FOREIGN KEY (tenant_id, cancelled_by) REFERENCES users (tenant_id, id),
  CHECK ((cancelled_at IS NULL AND cancelled_by IS NULL AND cancel_reason IS NULL)
      OR (cancelled_at IS NOT NULL AND cancelled_by IS NOT NULL
          AND length(trim(cancel_reason)) BETWEEN 3 AND 300))
);
CREATE INDEX sales_register_entries_day ON sales_register_entries (tenant_id, entry_day, created_at);

CREATE FUNCTION sales_register_cancel_only() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  IF OLD.cancelled_at IS NOT NULL OR NEW.cancelled_at IS NULL
     OR (to_jsonb(NEW) - 'cancelled_at' - 'cancelled_by' - 'cancel_reason')
        IS DISTINCT FROM (to_jsonb(OLD) - 'cancelled_at' - 'cancelled_by' - 'cancel_reason') THEN
    RAISE EXCEPTION 'Registre des ventes : une ligne s''annule une fois, elle ne se modifie pas'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER sales_register_cancel_only BEFORE UPDATE ON sales_register_entries
  FOR EACH ROW EXECUTE FUNCTION sales_register_cancel_only();
CREATE TRIGGER sales_register_no_delete BEFORE DELETE ON sales_register_entries
  FOR EACH ROW EXECUTE FUNCTION no_delete();
CREATE TRIGGER sales_register_no_truncate BEFORE TRUNCATE ON sales_register_entries
  FOR EACH STATEMENT EXECUTE FUNCTION no_delete();

ALTER TABLE sales_register_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales_register_entries FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON sales_register_entries USING (tenant_id = current_tenant_id())
  WITH CHECK (tenant_id = current_tenant_id());

GRANT SELECT, INSERT ON sales_register_entries TO pharvo_app;
GRANT UPDATE (cancelled_at, cancelled_by, cancel_reason) ON sales_register_entries TO pharvo_app;
