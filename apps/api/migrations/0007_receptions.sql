-- S5 : réceptions fournisseurs, retours fournisseurs, seuil de surstock (PRD F-02, F-05, F-07 ;
-- ADR-0008). Un brouillon de réception ne touche jamais au stock ; seule sa validation produit
-- les lots et les mouvements « réception ». Une réception validée ou annulée est figée.

-- Seuil de surstock (F-05) ------------------------------------------------------------------
ALTER TABLE products
  ADD COLUMN max_stock integer CHECK (max_stock IS NULL OR max_stock > 0),
  ADD CONSTRAINT products_max_above_min CHECK (max_stock IS NULL OR max_stock > min_stock);

-- Fournisseurs ------------------------------------------------------------------------------
CREATE TABLE suppliers (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL REFERENCES tenants (id),
  name       text NOT NULL CHECK (length(trim(name)) BETWEEN 2 AND 120),
  phone      text CHECK (phone IS NULL OR length(phone) <= 40),
  email      text CHECK (email IS NULL OR length(email) <= 120),
  address    text CHECK (address IS NULL OR length(address) <= 200),
  notes      text CHECK (notes IS NULL OR length(notes) <= 500),
  status     text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  version    integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid NOT NULL,
  UNIQUE (tenant_id, id)
);
CREATE UNIQUE INDEX suppliers_active_name
  ON suppliers (tenant_id, lower(name)) WHERE status = 'active';

-- Lien lot → fournisseur (le nom reste copié dans lots.supplier_name, figé) ----------------
ALTER TABLE lots ADD COLUMN supplier_id uuid;
ALTER TABLE lots
  ADD CONSTRAINT lots_supplier_fk FOREIGN KEY (tenant_id, supplier_id)
  REFERENCES suppliers (tenant_id, id);

-- Réceptions (bons) -------------------------------------------------------------------------
CREATE TABLE receptions (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id               uuid NOT NULL REFERENCES tenants (id),
  supplier_id             uuid NOT NULL,
  delivery_ref            text NOT NULL CHECK (length(trim(delivery_ref)) BETWEEN 1 AND 60),
  document_date           date NOT NULL,
  notes                   text CHECK (notes IS NULL OR length(notes) <= 500),
  status                  text NOT NULL DEFAULT 'draft'
                            CHECK (status IN ('draft', 'validated', 'cancelled')),
  version                 integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at              timestamptz NOT NULL DEFAULT now(),
  created_by              uuid NOT NULL,
  updated_at              timestamptz NOT NULL DEFAULT now(),
  updated_by              uuid NOT NULL,
  validated_at            timestamptz,
  validated_by            uuid,
  validation_operation_id uuid REFERENCES operations (id),
  -- Valeur d'achat des quantités entrées en stock : dette indicative (règles à valider).
  accepted_value_xof      bigint CHECK (accepted_value_xof IS NULL OR accepted_value_xof >= 0),
  cancelled_at            timestamptz,
  cancelled_by            uuid,
  cancel_reason           text,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, supplier_id) REFERENCES suppliers (tenant_id, id),
  CHECK (status <> 'validated' OR (validated_at IS NOT NULL AND validated_by IS NOT NULL
                                   AND validation_operation_id IS NOT NULL)),
  CHECK (status <> 'cancelled' OR (cancelled_at IS NOT NULL AND cancelled_by IS NOT NULL
                                   AND coalesce(length(trim(cancel_reason)), 0) >= 3))
);
-- Un même bon de livraison ne peut pas être saisi deux fois chez un fournisseur.
CREATE UNIQUE INDEX receptions_unique_delivery
  ON receptions (tenant_id, supplier_id, lower(delivery_ref)) WHERE status <> 'cancelled';
CREATE INDEX receptions_recent ON receptions (tenant_id, created_at DESC);

CREATE TABLE reception_lines (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          uuid NOT NULL REFERENCES tenants (id),
  reception_id       uuid NOT NULL,
  line_no            integer NOT NULL CHECK (line_no > 0),
  product_id         uuid NOT NULL,
  expected_qty       integer NOT NULL CHECK (expected_qty >= 0),
  received_qty       integer NOT NULL CHECK (received_qty >= 0),
  damaged_qty        integer NOT NULL DEFAULT 0 CHECK (damaged_qty >= 0),
  lot_number         text CHECK (lot_number IS NULL OR length(trim(lot_number)) BETWEEN 1 AND 40),
  expires_on         date,
  purchase_price_xof bigint CHECK (purchase_price_xof IS NULL OR purchase_price_xof >= 0),
  lot_id             uuid,
  UNIQUE (reception_id, line_no),
  FOREIGN KEY (tenant_id, reception_id) REFERENCES receptions (tenant_id, id),
  FOREIGN KEY (tenant_id, product_id) REFERENCES products (tenant_id, id),
  FOREIGN KEY (tenant_id, lot_id) REFERENCES lots (tenant_id, id),
  CHECK (damaged_qty <= received_qty),
  CHECK (expected_qty > 0 OR received_qty > 0)
);
CREATE INDEX reception_lines_reception ON reception_lines (tenant_id, reception_id, line_no);
CREATE INDEX reception_lines_product ON reception_lines (tenant_id, product_id);

-- Une réception validée ou annulée est figée, ses lignes aussi ----------------------------
CREATE FUNCTION reception_frozen() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  IF OLD.status <> 'draft' THEN
    RAISE EXCEPTION 'Réception % : modification interdite après validation ou annulation',
      OLD.id USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Une réception ne se supprime pas : l''annuler avec un motif'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER receptions_frozen BEFORE UPDATE OR DELETE ON receptions
  FOR EACH ROW EXECUTE FUNCTION reception_frozen();

CREATE FUNCTION reception_line_frozen() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
DECLARE
  rid uuid := CASE WHEN TG_OP = 'INSERT' THEN NEW.reception_id ELSE OLD.reception_id END;
  st text;
BEGIN
  SELECT status INTO st FROM receptions WHERE id = rid;
  IF st IS DISTINCT FROM 'draft' THEN
    RAISE EXCEPTION 'Lignes de la réception % figées (statut %)', rid, st
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END
$$;
CREATE TRIGGER reception_lines_frozen BEFORE INSERT OR UPDATE OR DELETE ON reception_lines
  FOR EACH ROW EXECUTE FUNCTION reception_line_frozen();

-- Retours fournisseurs (bons de retour) ; les quantités sont les mouvements de l'opération --
CREATE TABLE supplier_returns (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES tenants (id),
  supplier_id  uuid NOT NULL,
  return_ref   text CHECK (return_ref IS NULL OR length(return_ref) <= 60),
  reason       text NOT NULL CHECK (length(trim(reason)) BETWEEN 3 AND 500),
  operation_id uuid NOT NULL UNIQUE REFERENCES operations (id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  created_by   uuid NOT NULL,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, supplier_id) REFERENCES suppliers (tenant_id, id)
);
CREATE INDEX supplier_returns_recent ON supplier_returns (tenant_id, created_at DESC);

CREATE TRIGGER supplier_returns_append_only BEFORE UPDATE OR DELETE ON supplier_returns
  FOR EACH ROW EXECUTE FUNCTION append_only_row();

-- Isolation par officine, pas de suppression ni de TRUNCATE --------------------------------
DO $$
DECLARE t text;
BEGIN
  EXECUTE 'CREATE TRIGGER suppliers_no_delete BEFORE DELETE ON suppliers
    FOR EACH ROW EXECUTE FUNCTION no_delete()';
  FOREACH t IN ARRAY ARRAY['suppliers', 'receptions', 'reception_lines', 'supplier_returns'] LOOP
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

GRANT SELECT, INSERT, UPDATE ON suppliers, receptions TO pharvo_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON reception_lines TO pharvo_app;
GRANT SELECT, INSERT ON supplier_returns TO pharvo_app;
