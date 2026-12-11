-- S8 : rapprochement des paiements électroniques à la fermeture et à la passation (ADR-0015).
-- La personne responsable saisit, à l'aveugle, les totaux Wave, Orange Money et carte vus sur
-- son téléphone marchand et sur le relevé du terminal. Un écart ouvre une anomalie (ADR-0014).

-- Montants déclarés et attendus, figés à la fin de la session : {"wave": n, "orange_money": n, "card": n}.
ALTER TABLE cash_sessions
  ADD COLUMN closing_electronic jsonb,
  ADD COLUMN closing_electronic_expected jsonb,
  ADD CONSTRAINT cash_sessions_electronic_closed
    CHECK ((closing_electronic IS NULL AND closing_electronic_expected IS NULL)
           OR (status = 'closed' AND closing_electronic IS NOT NULL
               AND closing_electronic_expected IS NOT NULL));

-- Écarts électroniques d'une anomalie : seulement les moyens en écart, {"wave": -500}.
ALTER TABLE cash_anomalies ADD COLUMN electronic_gaps jsonb;

-- Une anomalie peut maintenant naître d'un seul écart électronique.
DO $$
DECLARE c text;
BEGIN
  SELECT conname INTO c FROM pg_constraint
   WHERE conrelid = 'cash_anomalies'::regclass AND contype = 'c'
     AND pg_get_constraintdef(oid) LIKE '%gap_xof <> 0%reserved%';
  IF c IS NULL THEN
    RAISE EXCEPTION 'Contrainte « écart ou réserve » introuvable sur cash_anomalies';
  END IF;
  EXECUTE format('ALTER TABLE cash_anomalies DROP CONSTRAINT %I', c);
END
$$;
ALTER TABLE cash_anomalies ADD CONSTRAINT cash_anomalies_has_reason
  CHECK (gap_xof <> 0 OR reserved OR electronic_gaps IS NOT NULL);
