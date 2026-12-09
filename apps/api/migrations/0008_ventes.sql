-- S6a : vente au comptoir payée comptant (PRD D-01, D-02, F-03, F-04 ; ADR-0009).
-- Une vente est une opération du journal (son identifiant est choisi par le poste : idempotence),
-- des lignes au prix figé, un ou plusieurs paiements, et des mouvements de stock « vente »
-- répartis par lot selon le premier périmé, premier sorti. Une vente enregistrée est figée :
-- son annulation passera par une contre-opération (S9), jamais par une modification.

CREATE TABLE sales (
  id                      uuid PRIMARY KEY REFERENCES operations (id),
  tenant_id               uuid NOT NULL REFERENCES tenants (id),
  -- Numéro de ticket, continu par officine.
  sale_no                 bigint NOT NULL CHECK (sale_no > 0),
  device_id               uuid NOT NULL,
  total_xof               bigint NOT NULL CHECK (total_xof >= 0),
  cash_tendered_xof       bigint CHECK (cash_tendered_xof IS NULL OR cash_tendered_xof >= 0),
  change_xof              bigint NOT NULL DEFAULT 0 CHECK (change_xof >= 0),
  -- Médicaments sur ordonnance : référence de l'ordonnance et pharmacien qui a validé.
  prescription_ref        text CHECK (prescription_ref IS NULL OR length(prescription_ref) <= 60),
  prescription_validated_by uuid,
  created_at              timestamptz NOT NULL DEFAULT now(),
  created_by              uuid NOT NULL,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, sale_no)
);
CREATE INDEX sales_recent ON sales (tenant_id, created_at DESC);

CREATE TABLE sale_lines (
  tenant_id             uuid NOT NULL REFERENCES tenants (id),
  sale_id               uuid NOT NULL,
  line_no               integer NOT NULL CHECK (line_no > 0),
  product_id            uuid NOT NULL,
  -- Nom et prix copiés au moment de la vente : le ticket ne change pas si le catalogue change.
  product_name          text NOT NULL,
  quantity              integer NOT NULL CHECK (quantity > 0),
  unit_price_xof        bigint NOT NULL CHECK (unit_price_xof >= 0),
  line_total_xof        bigint NOT NULL CHECK (line_total_xof = quantity * unit_price_xof),
  prescription_required boolean NOT NULL DEFAULT false,
  PRIMARY KEY (sale_id, line_no),
  FOREIGN KEY (tenant_id, sale_id) REFERENCES sales (tenant_id, id),
  FOREIGN KEY (tenant_id, product_id) REFERENCES products (tenant_id, id)
);
CREATE INDEX sale_lines_product ON sale_lines (tenant_id, product_id);

CREATE TABLE sale_payments (
  tenant_id  uuid NOT NULL REFERENCES tenants (id),
  sale_id    uuid NOT NULL,
  method     text NOT NULL CHECK (method IN ('cash', 'wave', 'orange_money', 'card')),
  amount_xof bigint NOT NULL CHECK (amount_xof > 0),
  reference  text CHECK (reference IS NULL OR length(reference) <= 60),
  PRIMARY KEY (sale_id, method),
  FOREIGN KEY (tenant_id, sale_id) REFERENCES sales (tenant_id, id),
  CHECK (method NOT IN ('wave', 'orange_money') OR length(trim(reference)) > 0)
);

-- Figées : ni modification, ni suppression, ni TRUNCATE ; isolation par officine ------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['sales', 'sale_lines', 'sale_payments'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON %I
      FOR EACH ROW EXECUTE FUNCTION append_only_row()', t || '_append_only', t);
    EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON %I
      FOR EACH STATEMENT EXECUTE FUNCTION no_delete()', t || '_no_truncate', t);
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (tenant_id = current_tenant_id())
         WITH CHECK (tenant_id = current_tenant_id())', t);
  END LOOP;
END
$$;

GRANT SELECT, INSERT ON sales, sale_lines, sale_payments TO pharvo_app;
