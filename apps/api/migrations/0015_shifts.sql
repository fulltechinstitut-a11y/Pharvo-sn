-- S8 : shifts et heures de relais de l'officine (PRD A-09 / C-04 ; ADR-0016).
-- Liste ordonnée : [{"name", "start" (HH:MM, Dakar), "groupId", "days" (1 = lundi … 7)}].
-- Le premier shift ouvre la journée de caisse ; liste vide = journée de minuit à minuit.
-- La forme détaillée est validée par l'API (schéma partagé du domaine).
ALTER TABLE tenant_settings
  ADD COLUMN shifts jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(shifts) = 'array' AND jsonb_array_length(shifts) <= 8);
