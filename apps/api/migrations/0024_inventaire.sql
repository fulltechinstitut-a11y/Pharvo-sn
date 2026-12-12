-- S12, 1er lot : inventaire avec gel de zone, comptage aveugle et écarts motivés (PRD F-06 ;
-- ADR-0028). Une zone est un ensemble d'emplacements physiques (rayon, réserve…) ; pendant
-- l'inventaire, seuls les ventes et leurs retours font encore bouger le stock de la zone. Le
-- comptage enregistre aussi le stock théorique du moment : les ventes faites ensuite touchent
-- autant le réel que le théorique et ne faussent pas l'écart. Validation par une autre personne
-- que les compteurs ; les écarts deviennent des mouvements « inventory » par lot.

-- Emplacement physique du produit. NULL : sans emplacement.
ALTER TABLE products ADD COLUMN location text
  CHECK (location IS NULL OR length(trim(location)) BETWEEN 1 AND 60);
CREATE INDEX products_location ON products (tenant_id, lower(location));

-- Campagne : figée à l'ouverture. `locations` NULL : toute l'officine ; '' désigne les
-- produits sans emplacement. L'identifiant est celui de l'opération d'ouverture.
CREATE TABLE inventory_campaigns (
  id         uuid PRIMARY KEY,
  tenant_id  uuid NOT NULL REFERENCES tenants (id),
  label      text NOT NULL CHECK (length(trim(label)) BETWEEN 2 AND 80),
  locations  text[] CHECK (locations IS NULL OR cardinality(locations) BETWEEN 1 AND 50),
  opened_by  uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, id) REFERENCES operations (tenant_id, id),
  FOREIGN KEY (tenant_id, opened_by) REFERENCES users (tenant_id, id)
);
CREATE INDEX inventory_campaigns_recent ON inventory_campaigns (tenant_id, created_at DESC);

-- Comptages : un recomptage ajoute une ligne, le dernier comptage du lot fait foi.
CREATE TABLE inventory_counts (
  id              uuid PRIMARY KEY,
  tenant_id       uuid NOT NULL REFERENCES tenants (id),
  campaign_id     uuid NOT NULL,
  lot_id          uuid NOT NULL,
  product_id      uuid NOT NULL,
  counted_qty     integer NOT NULL CHECK (counted_qty BETWEEN 0 AND 1000000),
  -- Stock théorique du lot au moment du comptage (jamais montré au compteur).
  theoretical_qty integer NOT NULL,
  counted_by      uuid NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, id) REFERENCES operations (tenant_id, id),
  FOREIGN KEY (tenant_id, campaign_id) REFERENCES inventory_campaigns (tenant_id, id),
  FOREIGN KEY (tenant_id, lot_id) REFERENCES lots (tenant_id, id),
  FOREIGN KEY (tenant_id, product_id) REFERENCES products (tenant_id, id),
  FOREIGN KEY (tenant_id, counted_by) REFERENCES users (tenant_id, id)
);
CREATE INDEX inventory_counts_lot ON inventory_counts (tenant_id, campaign_id, lot_id, created_at DESC);

-- Clôture : validation (écarts motivés, mouvement de stock) ou abandon motivé. Une seule, figée.
CREATE TABLE inventory_closures (
  campaign_id          uuid PRIMARY KEY,
  tenant_id            uuid NOT NULL REFERENCES tenants (id),
  decision             text NOT NULL CHECK (decision IN ('validated', 'cancelled')),
  comment              text CHECK (comment IS NULL OR length(comment) <= 500),
  -- Écarts validés : [{ lotId, productId, counted, theoretical, applied, reason }].
  lines                jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(lines) = 'array'),
  stock_operation_id   uuid,
  decided_by           uuid NOT NULL,
  operation_id         uuid NOT NULL,
  created_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, campaign_id),
  FOREIGN KEY (tenant_id, campaign_id) REFERENCES inventory_campaigns (tenant_id, id),
  FOREIGN KEY (tenant_id, operation_id) REFERENCES operations (tenant_id, id),
  FOREIGN KEY (tenant_id, stock_operation_id) REFERENCES operations (tenant_id, id),
  FOREIGN KEY (tenant_id, decided_by) REFERENCES users (tenant_id, id),
  CHECK (decision = 'validated' OR (comment IS NOT NULL AND stock_operation_id IS NULL))
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['inventory_campaigns', 'inventory_counts', 'inventory_closures'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON %I
                    FOR EACH ROW EXECUTE FUNCTION append_only_row()', t || '_append_only', t);
    EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON %I
                    FOR EACH STATEMENT EXECUTE FUNCTION no_delete()', t || '_no_truncate', t);
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id = current_tenant_id())
                    WITH CHECK (tenant_id = current_tenant_id())', t);
    EXECUTE format('GRANT SELECT, INSERT ON %I TO pharvo_app', t);
  END LOOP;
END
$$;

-- Gel : en base, tout mouvement autre que vente, retour client ou écart d'inventaire est refusé
-- sur un produit d'une zone en cours d'inventaire, quel que soit le parcours qui l'écrit.
-- Code d'erreur propre (PH409), traduit en 409 par l'API.
CREATE FUNCTION stock_movement_not_frozen() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
DECLARE
  campaign text;
BEGIN
  IF NEW.type IN ('sale', 'customer_return', 'inventory') THEN
    RETURN NEW;
  END IF;
  SELECT c.label INTO campaign
  FROM inventory_campaigns c
  JOIN products p ON p.id = NEW.product_id
  WHERE c.tenant_id = NEW.tenant_id
    AND NOT EXISTS (SELECT 1 FROM inventory_closures x WHERE x.campaign_id = c.id)
    AND (c.locations IS NULL OR coalesce(p.location, '') = ANY (c.locations))
  LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'Inventaire « % » en cours sur ce produit : mouvement bloqué jusqu''à sa clôture', campaign
      USING ERRCODE = 'PH409';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER stock_movements_not_frozen BEFORE INSERT ON stock_movements
  FOR EACH ROW EXECUTE FUNCTION stock_movement_not_frozen();
