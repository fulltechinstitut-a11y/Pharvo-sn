-- S6b-1 : crédit client (PRD D-03 ; ADR-0012).
-- Un client identifié peut laisser une partie d'une vente à crédit, dans la limite de son
-- plafond ; il rembourse plus tard à une caisse ouverte. Le solde n'est jamais stocké : il est
-- la somme des écritures (ventes à crédit − remboursements), qui sont figées.

-- Réglages du crédit ---------------------------------------------------------------------------
ALTER TABLE tenant_settings
  ADD COLUMN credit_default_limit_xof bigint NOT NULL DEFAULT 0
    CHECK (credit_default_limit_xof BETWEEN 0 AND 10000000),
  ADD COLUMN credit_overdue_days integer NOT NULL DEFAULT 30
    CHECK (credit_overdue_days BETWEEN 1 AND 365);

-- Fiches clients -------------------------------------------------------------------------------
CREATE TABLE customers (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES tenants (id),
  full_name        text NOT NULL CHECK (length(trim(full_name)) BETWEEN 2 AND 80),
  phone            text NOT NULL CHECK (length(phone) BETWEEN 7 AND 20),
  address          text CHECK (address IS NULL OR length(address) <= 120),
  id_number        text CHECK (id_number IS NULL OR length(id_number) <= 40),
  -- Plafond de crédit : 0 = pas de crédit sans validation d'un pharmacien.
  credit_limit_xof bigint NOT NULL DEFAULT 0 CHECK (credit_limit_xof BETWEEN 0 AND 10000000),
  created_at       timestamptz NOT NULL DEFAULT now(),
  created_by       uuid,
  updated_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);
CREATE INDEX customers_name ON customers (tenant_id, lower(full_name));
CREATE TRIGGER customers_no_delete BEFORE DELETE ON customers
  FOR EACH ROW EXECUTE FUNCTION append_only_row();
CREATE TRIGGER customers_no_truncate BEFORE TRUNCATE ON customers
  FOR EACH STATEMENT EXECUTE FUNCTION no_delete();

-- Ventes : client et pharmacien qui a validé un dépassement de plafond -------------------------
ALTER TABLE sales ADD COLUMN customer_id uuid;
ALTER TABLE sales ADD COLUMN credit_approved_by uuid;
ALTER TABLE sales ADD CONSTRAINT sales_customer_fk
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customers (tenant_id, id);
ALTER TABLE sales ADD CONSTRAINT sales_credit_approver_fk
  FOREIGN KEY (tenant_id, credit_approved_by) REFERENCES users (tenant_id, id);
CREATE INDEX sales_customer ON sales (tenant_id, customer_id) WHERE customer_id IS NOT NULL;

ALTER TABLE sale_payments DROP CONSTRAINT sale_payments_method_check;
ALTER TABLE sale_payments ADD CONSTRAINT sale_payments_method_check
  CHECK (method IN ('cash', 'wave', 'orange_money', 'card', 'credit'));

-- Écritures du compte client : figées ----------------------------------------------------------
-- L'identifiant est celui de l'opération au journal (la vente, ou le remboursement).
CREATE TABLE customer_credit_entries (
  id               uuid PRIMARY KEY REFERENCES operations (id),
  tenant_id        uuid NOT NULL REFERENCES tenants (id),
  customer_id      uuid NOT NULL,
  kind             text NOT NULL CHECK (kind IN ('sale', 'repayment')),
  amount_xof       bigint NOT NULL CHECK (amount_xof > 0),
  sale_id          uuid,
  method           text CHECK (method IN ('cash', 'wave', 'orange_money', 'card')),
  reference        text CHECK (reference IS NULL OR length(reference) <= 60),
  cash_session_id  uuid NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  created_by       uuid NOT NULL,
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customers (tenant_id, id),
  FOREIGN KEY (tenant_id, sale_id) REFERENCES sales (tenant_id, id),
  FOREIGN KEY (tenant_id, cash_session_id) REFERENCES cash_sessions (tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES users (tenant_id, id),
  CHECK (
    (kind = 'sale' AND sale_id = id AND method IS NULL AND reference IS NULL)
    OR (kind = 'repayment' AND sale_id IS NULL AND method IS NOT NULL)
  ),
  CHECK (method NOT IN ('wave', 'orange_money') OR length(trim(reference)) > 0)
);
CREATE INDEX customer_credit_entries_customer
  ON customer_credit_entries (tenant_id, customer_id, created_at);
CREATE INDEX customer_credit_entries_session
  ON customer_credit_entries (tenant_id, cash_session_id);
CREATE TRIGGER customer_credit_entries_append_only BEFORE UPDATE OR DELETE
  ON customer_credit_entries FOR EACH ROW EXECUTE FUNCTION append_only_row();
CREATE TRIGGER customer_credit_entries_no_truncate BEFORE TRUNCATE
  ON customer_credit_entries FOR EACH STATEMENT EXECUTE FUNCTION no_delete();

-- Isolation par officine -----------------------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['customers', 'customer_credit_entries'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (tenant_id = current_tenant_id())
         WITH CHECK (tenant_id = current_tenant_id())', t);
  END LOOP;
END
$$;
GRANT SELECT, INSERT, UPDATE ON customers TO pharvo_app;
GRANT SELECT, INSERT ON customer_credit_entries TO pharvo_app;
