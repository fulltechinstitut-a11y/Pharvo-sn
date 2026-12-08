-- S4 : catalogue et stock (PRD Epic F, CDC §11, ADR-0007).
-- Le stock n'est jamais saisi : il est la somme des mouvements typés de chaque lot.
-- Lots et mouvements sont en ajout seul ; une correction est un nouveau mouvement motivé.

-- Familles de produits --------------------------------------------------------------------
CREATE TABLE product_families (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL REFERENCES tenants (id),
  name       text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 60),
  status     text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid NOT NULL,
  UNIQUE (tenant_id, id)
);
CREATE UNIQUE INDEX product_families_active_name
  ON product_families (tenant_id, lower(name)) WHERE status = 'active';

-- Produits (F-01) -------------------------------------------------------------------------
CREATE TABLE products (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants (id),
  name            text NOT NULL CHECK (length(trim(name)) BETWEEN 2 AND 120),
  presentation    text CHECK (presentation IS NULL OR length(presentation) <= 120),
  family_id       uuid,
  sale_price_xof  bigint NOT NULL CHECK (sale_price_xof >= 0),
  min_stock       integer NOT NULL DEFAULT 0 CHECK (min_stock >= 0),
  -- Paramètres réglementaires « à valider » (ordonnance, liste…) : enregistrés, non bloquants.
  regulatory      jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(regulatory) = 'object'),
  status          text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  version         integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at      timestamptz NOT NULL DEFAULT now(),
  created_by      uuid NOT NULL,
  updated_at      timestamptz NOT NULL DEFAULT now(),
  updated_by      uuid NOT NULL,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, family_id) REFERENCES product_families (tenant_id, id)
);
CREATE INDEX products_name ON products (tenant_id, lower(name));
CREATE INDEX products_family ON products (tenant_id, family_id);

-- Codes-barres : plusieurs par produit, uniques dans l'officine tant qu'ils sont actifs -----
CREATE TABLE product_barcodes (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL REFERENCES tenants (id),
  product_id uuid NOT NULL,
  code       text NOT NULL CHECK (code ~ '^[A-Za-z0-9-]{4,32}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid NOT NULL,
  removed_at timestamptz,
  removed_by uuid,
  FOREIGN KEY (tenant_id, product_id) REFERENCES products (tenant_id, id)
);
CREATE UNIQUE INDEX product_barcodes_active_code
  ON product_barcodes (tenant_id, code) WHERE removed_at IS NULL;
CREATE INDEX product_barcodes_product ON product_barcodes (tenant_id, product_id);

-- Lots : numéro, péremption, fournisseur, prix d'achat, document de réception --------------
CREATE TABLE lots (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          uuid NOT NULL REFERENCES tenants (id),
  product_id         uuid NOT NULL,
  lot_number         text NOT NULL CHECK (length(trim(lot_number)) BETWEEN 1 AND 40),
  expires_on         date NOT NULL,
  purchase_price_xof bigint CHECK (purchase_price_xof IS NULL OR purchase_price_xof >= 0),
  supplier_name      text CHECK (supplier_name IS NULL OR length(supplier_name) <= 120),
  reception_ref      text CHECK (reception_ref IS NULL OR length(reception_ref) <= 60),
  created_at         timestamptz NOT NULL DEFAULT now(),
  created_by         uuid NOT NULL,
  operation_id       uuid NOT NULL REFERENCES operations (id),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, product_id, lot_number, expires_on),
  FOREIGN KEY (tenant_id, product_id) REFERENCES products (tenant_id, id)
);
CREATE INDEX lots_product ON lots (tenant_id, product_id, expires_on);

-- Mouvements typés (ajout seul), chacun rattaché à l'opération du journal qui l'a créé ------
CREATE TABLE stock_movements (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES tenants (id),
  operation_id uuid NOT NULL REFERENCES operations (id),
  lot_id       uuid NOT NULL,
  product_id   uuid NOT NULL,
  type         text NOT NULL CHECK (type IN ('opening', 'reception', 'sale', 'customer_return',
                 'supplier_return', 'breakage', 'expiry', 'inventory', 'transfer', 'adjustment')),
  quantity     integer NOT NULL CHECK (quantity <> 0),
  created_at   timestamptz NOT NULL DEFAULT now(),
  created_by   uuid NOT NULL,
  FOREIGN KEY (tenant_id, lot_id) REFERENCES lots (tenant_id, id),
  FOREIGN KEY (tenant_id, product_id) REFERENCES products (tenant_id, id),
  -- Sens imposé par le type (le service le vérifie aussi, avec un message explicite).
  CHECK (
    (type IN ('opening', 'reception', 'customer_return') AND quantity > 0)
    OR (type IN ('sale', 'supplier_return', 'breakage', 'expiry') AND quantity < 0)
    OR type IN ('inventory', 'transfer', 'adjustment')
  )
);
CREATE INDEX stock_movements_lot ON stock_movements (tenant_id, lot_id);
CREATE INDEX stock_movements_product ON stock_movements (tenant_id, product_id, created_at DESC);
CREATE INDEX stock_movements_created ON stock_movements (tenant_id, created_at DESC);

-- Cohérence : un mouvement doit porter le produit de son lot -------------------------------
CREATE FUNCTION stock_movement_product_matches_lot() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM lots WHERE id = NEW.lot_id AND product_id = NEW.product_id) THEN
    RAISE EXCEPTION 'Mouvement de stock : le produit ne correspond pas au lot'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER stock_movements_product_matches_lot BEFORE INSERT ON stock_movements
  FOR EACH ROW EXECUTE FUNCTION stock_movement_product_matches_lot();

-- Invariant : le stock d'un lot n'est jamais négatif (vérifié à la validation) -------------
CREATE FUNCTION stock_lot_not_negative() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
DECLARE
  balance bigint;
BEGIN
  SELECT coalesce(sum(quantity), 0) INTO balance FROM stock_movements WHERE lot_id = NEW.lot_id;
  IF balance < 0 THEN
    RAISE EXCEPTION 'Stock insuffisant sur le lot (solde %)', balance
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END
$$;
CREATE CONSTRAINT TRIGGER stock_movements_not_negative AFTER INSERT ON stock_movements
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION stock_lot_not_negative();

-- Lots et mouvements : ni modification ni suppression -------------------------------------
CREATE FUNCTION append_only_row() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  RAISE EXCEPTION '% interdit sur % : enregistrer un mouvement correctif', TG_OP, TG_TABLE_NAME
    USING ERRCODE = 'insufficient_privilege';
END
$$;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['lots', 'stock_movements'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON %I
      FOR EACH ROW EXECUTE FUNCTION append_only_row()', t || '_append_only', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['product_families', 'products', 'product_barcodes'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE DELETE ON %I
      FOR EACH ROW EXECUTE FUNCTION no_delete()', t || '_no_delete', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['product_families', 'products', 'product_barcodes', 'lots',
                           'stock_movements'] LOOP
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

-- Projection : stock par lot, dérivé des mouvements (soumis à la RLS de l'appelant) --------
CREATE VIEW lot_balances WITH (security_invoker = true) AS
  SELECT l.tenant_id, l.id AS lot_id, l.product_id, l.lot_number, l.expires_on,
         coalesce(sum(m.quantity), 0)::bigint AS quantity
  FROM lots l
  LEFT JOIN stock_movements m ON m.lot_id = l.id
  GROUP BY l.tenant_id, l.id;

GRANT SELECT, INSERT, UPDATE ON product_families, products, product_barcodes TO pharvo_app;
GRANT SELECT, INSERT ON lots, stock_movements TO pharvo_app;
GRANT SELECT ON lot_balances TO pharvo_app;
