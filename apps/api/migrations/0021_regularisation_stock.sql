-- S9 : régularisation de stock et casse avec seconde validation (PRD Epic E et F ; ADR-0022).
-- Au-delà du seuil de valeur, la demande attend dans « Validations en attente » : le stock ne
-- bouge qu'à la validation d'une autre personne habilitée. Même socle que les annulations et
-- les changements de prix (demande + décision, figées, auto-validation interdite en base).

-- Réglages de l'officine : seuil (valeur par défaut côté domaine).
ALTER TABLE tenant_settings ADD COLUMN stock_adjustment_settings jsonb NOT NULL
  DEFAULT '{}'::jsonb CHECK (jsonb_typeof(stock_adjustment_settings) = 'object');

ALTER TABLE sensitive_requests DROP CONSTRAINT sensitive_requests_type_check;
ALTER TABLE sensitive_requests ADD CONSTRAINT sensitive_requests_type_check
  CHECK (type IN ('sale_reversal', 'price_change', 'stock_adjustment'));
