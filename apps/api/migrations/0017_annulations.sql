-- S9 : opérations sensibles — socle des validations et annulation / retour de vente
-- (PRD Epic E, B-04 ; ADR-0018). Une vente n'est jamais modifiée : elle est compensée par une
-- contre-opération liée au ticket, motivée, attribuée, et validée par une autre personne
-- au-delà du seuil. Tout est figé (ni modification, ni suppression).

-- Réglages de l'officine : délai, seuil par défaut, motifs (valeurs par défaut côté domaine).
ALTER TABLE tenant_settings ADD COLUMN reversal_settings jsonb NOT NULL DEFAULT '{}'::jsonb
  CHECK (jsonb_typeof(reversal_settings) = 'object');

-- Socle : demande d'opération sensible -------------------------------------------------------
-- Son identifiant est celui de l'opération « demande » au journal.
CREATE TABLE sensitive_requests (
  id               uuid PRIMARY KEY REFERENCES operations (id),
  tenant_id        uuid NOT NULL REFERENCES tenants (id),
  type             text NOT NULL CHECK (type IN ('sale_reversal')),
  amount_xof       bigint NOT NULL CHECK (amount_xof >= 0),
  reason           text NOT NULL CHECK (length(reason) BETWEEN 2 AND 60),
  comment          text CHECK (comment IS NULL OR length(comment) <= 280),
  -- Détail de la demande (lignes rendues, répartition du remboursement).
  payload          jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object'),
  sale_id          uuid,
  -- Session de caisse du demandeur : les espèces rendues en sortent.
  cash_session_id  uuid,
  requested_by     uuid NOT NULL,
  device_id        uuid NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, sale_id) REFERENCES sales (tenant_id, id),
  FOREIGN KEY (tenant_id, cash_session_id) REFERENCES cash_sessions (tenant_id, id),
  FOREIGN KEY (tenant_id, requested_by) REFERENCES users (tenant_id, id),
  CHECK (type <> 'sale_reversal' OR sale_id IS NOT NULL)
);
CREATE INDEX sensitive_requests_recent ON sensitive_requests (tenant_id, created_at DESC);
CREATE INDEX sensitive_requests_sale ON sensitive_requests (tenant_id, sale_id);

-- Décision d'une autre personne : une seule par demande ------------------------------------------
CREATE TABLE sensitive_decisions (
  request_id    uuid PRIMARY KEY,
  tenant_id     uuid NOT NULL REFERENCES tenants (id),
  operation_id  uuid NOT NULL UNIQUE REFERENCES operations (id),
  decision      text NOT NULL CHECK (decision IN ('approved', 'rejected')),
  decided_by    uuid NOT NULL,
  comment       text CHECK (comment IS NULL OR length(comment) <= 280),
  created_at    timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, request_id) REFERENCES sensitive_requests (tenant_id, id),
  FOREIGN KEY (tenant_id, decided_by) REFERENCES users (tenant_id, id),
  CHECK (decision = 'approved' OR length(trim(comment)) > 0)
);

-- Interdiction d'auto-validation, imposée par la base elle-même.
CREATE FUNCTION sensitive_decision_not_self() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM sensitive_requests
             WHERE id = NEW.request_id AND requested_by = NEW.decided_by) THEN
    RAISE EXCEPTION 'Un demandeur ne peut pas valider sa propre demande'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER sensitive_decisions_not_self BEFORE INSERT ON sensitive_decisions
  FOR EACH ROW EXECUTE FUNCTION sensitive_decision_not_self();

-- Contre-opération : annulation ou retour d'une vente ----------------------------------------
CREATE TABLE sale_reversals (
  id               uuid PRIMARY KEY REFERENCES operations (id),
  tenant_id        uuid NOT NULL REFERENCES tenants (id),
  request_id       uuid NOT NULL UNIQUE,
  sale_id          uuid NOT NULL,
  kind             text NOT NULL CHECK (kind IN ('cancel', 'return')),
  total_xof        bigint NOT NULL CHECK (total_xof > 0),
  -- Session d'où sortent les espèces rendues (aucune si rien n'est rendu en espèces).
  cash_session_id  uuid,
  created_by       uuid NOT NULL,
  -- Second validateur, quand la règle l'exigeait.
  validated_by     uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, request_id) REFERENCES sensitive_requests (tenant_id, id),
  FOREIGN KEY (tenant_id, sale_id) REFERENCES sales (tenant_id, id),
  FOREIGN KEY (tenant_id, cash_session_id) REFERENCES cash_sessions (tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES users (tenant_id, id),
  FOREIGN KEY (tenant_id, validated_by) REFERENCES users (tenant_id, id),
  CHECK (validated_by IS NULL OR validated_by <> created_by)
);
CREATE INDEX sale_reversals_sale ON sale_reversals (tenant_id, sale_id);
CREATE INDEX sale_reversals_recent ON sale_reversals (tenant_id, created_at DESC);
CREATE INDEX sale_reversals_session ON sale_reversals (tenant_id, cash_session_id);

CREATE TABLE sale_reversal_lines (
  tenant_id    uuid NOT NULL REFERENCES tenants (id),
  reversal_id  uuid NOT NULL,
  line_no      integer NOT NULL CHECK (line_no > 0),
  product_id   uuid NOT NULL,
  quantity     integer NOT NULL CHECK (quantity > 0),
  amount_xof   bigint NOT NULL CHECK (amount_xof >= 0),
  PRIMARY KEY (reversal_id, line_no),
  FOREIGN KEY (tenant_id, reversal_id) REFERENCES sale_reversals (tenant_id, id),
  FOREIGN KEY (tenant_id, product_id) REFERENCES products (tenant_id, id)
);

-- Remboursement par moyen : espèces (sorties de la caisse), crédit (dette diminuée),
-- Wave / Orange Money / carte (à rembourser par ce moyen, hors PHARVO).
CREATE TABLE sale_reversal_refunds (
  tenant_id    uuid NOT NULL REFERENCES tenants (id),
  reversal_id  uuid NOT NULL,
  method       text NOT NULL CHECK (method IN ('cash', 'wave', 'orange_money', 'card', 'credit')),
  amount_xof   bigint NOT NULL CHECK (amount_xof > 0),
  PRIMARY KEY (reversal_id, method),
  FOREIGN KEY (tenant_id, reversal_id) REFERENCES sale_reversals (tenant_id, id)
);

-- Compte client : une annulation diminue la dette ----------------------------------------------
DO $$
DECLARE c record;
BEGIN
  FOR c IN SELECT conname FROM pg_constraint
           WHERE conrelid = 'customer_credit_entries'::regclass AND contype = 'c'
             AND pg_get_constraintdef(oid) LIKE '%kind%' LOOP
    EXECUTE format('ALTER TABLE customer_credit_entries DROP CONSTRAINT %I', c.conname);
  END LOOP;
END
$$;
ALTER TABLE customer_credit_entries ADD CONSTRAINT customer_credit_entries_kind_check
  CHECK (kind IN ('sale', 'repayment', 'reversal'));
ALTER TABLE customer_credit_entries ADD CONSTRAINT customer_credit_entries_kind_shape
  CHECK (
    (kind = 'sale' AND sale_id = id AND method IS NULL AND reference IS NULL)
    OR (kind = 'repayment' AND sale_id IS NULL AND method IS NOT NULL)
    OR (kind = 'reversal' AND sale_id IS NOT NULL AND sale_id <> id AND method IS NULL
        AND reference IS NULL)
  );

-- Figées ; isolation par officine --------------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['sensitive_requests', 'sensitive_decisions', 'sale_reversals',
                           'sale_reversal_lines', 'sale_reversal_refunds'] LOOP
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

GRANT SELECT, INSERT ON sensitive_requests, sensitive_decisions, sale_reversals,
  sale_reversal_lines, sale_reversal_refunds TO pharvo_app;
