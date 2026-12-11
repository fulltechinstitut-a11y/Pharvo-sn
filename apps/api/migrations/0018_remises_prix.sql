-- S9 : remises exceptionnelles et changements de prix (PRD Epic E, B-04 ; ADR-0019).
-- Une remise porte sur le total du ticket : la vente garde son montant net payé (total_xof),
-- la remise est tracée à part, avec son motif, son auteur et, au-delà du seuil, la personne
-- qui l'a validée sur place. Un changement de prix au-delà du seuil de variation attend la
-- validation d'une autre personne dans « Validations en attente ». Tout est figé.

-- Réglages de l'officine : seuils et motifs (valeurs par défaut côté domaine).
ALTER TABLE tenant_settings ADD COLUMN pricing_settings jsonb NOT NULL DEFAULT '{}'::jsonb
  CHECK (jsonb_typeof(pricing_settings) = 'object');

-- Remise d'une vente -----------------------------------------------------------------------------
CREATE TABLE sale_discounts (
  sale_id      uuid PRIMARY KEY,
  tenant_id    uuid NOT NULL REFERENCES tenants (id),
  kind         text NOT NULL CHECK (kind IN ('percent', 'amount')),
  value        bigint NOT NULL CHECK (value > 0),
  -- Total des lignes avant remise ; le net payé est sales.total_xof.
  gross_xof    bigint NOT NULL CHECK (gross_xof > 0),
  amount_xof   bigint NOT NULL CHECK (amount_xof > 0 AND amount_xof < gross_xof),
  reason       text NOT NULL CHECK (length(reason) BETWEEN 2 AND 60),
  comment      text CHECK (comment IS NULL OR length(comment) <= 280),
  granted_by   uuid NOT NULL,
  -- Seconde validation sur place, quand la règle l'exigeait : jamais le vendeur lui-même.
  approved_by  uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, sale_id) REFERENCES sales (tenant_id, id),
  FOREIGN KEY (tenant_id, granted_by) REFERENCES users (tenant_id, id),
  FOREIGN KEY (tenant_id, approved_by) REFERENCES users (tenant_id, id),
  CHECK (approved_by IS NULL OR approved_by <> granted_by),
  CHECK (kind <> 'percent' OR value <= 99)
);
CREATE INDEX sale_discounts_recent ON sale_discounts (tenant_id, created_at DESC);

-- Demande de changement de prix : même socle que les annulations ---------------------------------
ALTER TABLE sensitive_requests DROP CONSTRAINT sensitive_requests_type_check;
ALTER TABLE sensitive_requests ADD CONSTRAINT sensitive_requests_type_check
  CHECK (type IN ('sale_reversal', 'price_change'));
ALTER TABLE sensitive_requests ADD COLUMN product_id uuid;
ALTER TABLE sensitive_requests ADD CONSTRAINT sensitive_requests_product_fk
  FOREIGN KEY (tenant_id, product_id) REFERENCES products (tenant_id, id);
ALTER TABLE sensitive_requests ADD CONSTRAINT sensitive_requests_price_change_product
  CHECK (type <> 'price_change' OR product_id IS NOT NULL);
CREATE INDEX sensitive_requests_product ON sensitive_requests (tenant_id, product_id);

-- Historique des prix : chaque changement appliqué, direct ou validé -----------------------------
CREATE TABLE product_price_changes (
  id            uuid PRIMARY KEY REFERENCES operations (id),
  tenant_id     uuid NOT NULL REFERENCES tenants (id),
  product_id    uuid NOT NULL,
  old_price_xof bigint NOT NULL CHECK (old_price_xof >= 0),
  new_price_xof bigint NOT NULL CHECK (new_price_xof >= 0 AND new_price_xof <> old_price_xof),
  reason        text NOT NULL CHECK (length(trim(reason)) > 0),
  requested_by  uuid NOT NULL,
  -- Seconde validation, quand la variation dépassait le seuil.
  validated_by  uuid,
  request_id    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, product_id) REFERENCES products (tenant_id, id),
  FOREIGN KEY (tenant_id, requested_by) REFERENCES users (tenant_id, id),
  FOREIGN KEY (tenant_id, validated_by) REFERENCES users (tenant_id, id),
  FOREIGN KEY (tenant_id, request_id) REFERENCES sensitive_requests (tenant_id, id),
  CHECK (validated_by IS NULL OR validated_by <> requested_by)
);
CREATE INDEX product_price_changes_product
  ON product_price_changes (tenant_id, product_id, created_at DESC);

-- Figées ; isolation par officine --------------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['sale_discounts', 'product_price_changes'] LOOP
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

GRANT SELECT, INSERT ON sale_discounts, product_price_changes TO pharvo_app;
