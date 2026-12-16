-- Rayons et emplacements physiques (ADR-0031). Migration additive : aucune donnée existante
-- n'est modifiée. Organisation facultative : Rayon → Étagère → Niveau → Emplacement.
-- Un rayon est un repère de rangement : il ne touche jamais au stock, qui reste calculé à partir
-- des seuls mouvements (lot_balances). Le nom du rayon devient l'emplacement du produit
-- (`products.location`), qui sert de zone d'inventaire (ADR-0028).

CREATE TABLE aisles (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants (id),
  -- Même longueur que products.location : le nom y est recopié.
  name        text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 60),
  description text CHECK (description IS NULL OR length(description) <= 300),
  -- Où se trouve le rayon dans l'officine (salle de vente, réserve…).
  placement   text CHECK (placement IS NULL OR length(placement) <= 120),
  -- Un rayon se désactive, il ne se supprime jamais.
  status      text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid NOT NULL,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  updated_by  uuid NOT NULL,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES users (tenant_id, id),
  FOREIGN KEY (tenant_id, updated_by) REFERENCES users (tenant_id, id)
);
-- Nom unique dans l'officine, rayons désactivés compris : deux rayons ne partagent jamais une
-- zone d'inventaire ; un rayon désactivé se réactive plutôt que d'être recréé.
CREATE UNIQUE INDEX aisles_name ON aisles (tenant_id, lower(name));

-- Position du produit : rayon puis étagère, niveau, emplacement (repères libres, ex. E02).
ALTER TABLE products
  ADD COLUMN aisle_id    uuid,
  ADD COLUMN shelf       text CHECK (shelf IS NULL OR length(trim(shelf)) BETWEEN 1 AND 20),
  ADD COLUMN shelf_level text CHECK (shelf_level IS NULL OR length(trim(shelf_level)) BETWEEN 1 AND 20),
  ADD COLUMN slot        text CHECK (slot IS NULL OR length(trim(slot)) BETWEEN 1 AND 20),
  ADD CONSTRAINT products_aisle_fk FOREIGN KEY (tenant_id, aisle_id) REFERENCES aisles (tenant_id, id),
  -- Étagère, niveau et emplacement n'ont de sens qu'à l'intérieur d'un rayon.
  ADD CONSTRAINT products_position_needs_aisle
    CHECK (aisle_id IS NOT NULL OR (shelf IS NULL AND shelf_level IS NULL AND slot IS NULL));
CREATE INDEX products_aisle ON products (tenant_id, aisle_id);

CREATE TRIGGER aisles_no_delete BEFORE DELETE ON aisles
  FOR EACH ROW EXECUTE FUNCTION no_delete();
CREATE TRIGGER aisles_no_truncate BEFORE TRUNCATE ON aisles
  FOR EACH STATEMENT EXECUTE FUNCTION no_delete();
ALTER TABLE aisles ENABLE ROW LEVEL SECURITY;
ALTER TABLE aisles FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON aisles USING (tenant_id = current_tenant_id())
  WITH CHECK (tenant_id = current_tenant_id());
GRANT SELECT, INSERT, UPDATE ON aisles TO pharvo_app;
