-- Protection des accès (ADR-0032).

-- Essais ratés comptés par clé (ex. identifiant + adresse IP) quand aucun compte précis ne peut
-- être tenu pour responsable : identifiant porté par plusieurs officines. Table de plateforme :
-- le rôle des officines (pharvo_app) n'y a aucun accès.
CREATE TABLE auth_throttle (
  key           text PRIMARY KEY CHECK (length(key) BETWEEN 3 AND 200),
  failures      integer NOT NULL DEFAULT 0 CHECK (failures >= 0),
  window_start  timestamptz NOT NULL,
  blocked_until timestamptz
);
CREATE INDEX auth_throttle_window ON auth_throttle (window_start);

-- Seconde barrière : RLS activée sans aucune règle sur les tables de la plateforme. Même si un
-- droit était accordé par erreur à un autre rôle, il ne lirait aucune ligne. Sans FORCE : la
-- connexion de plateforme (propriétaire des tables) n'y est pas soumise.
ALTER TABLE auth_throttle ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_admins ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE signup_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE subscription_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_contacts ENABLE ROW LEVEL SECURITY;
