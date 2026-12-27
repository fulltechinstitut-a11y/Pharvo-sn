-- Coordonnées publiques de l'équipe PHARVO (site vitrine, page À propos, bouton WhatsApp),
-- modifiables dans l'espace d'administration. Table de plateforme : le rôle des officines
-- (pharvo_app) n'y a aucun accès. Une seule ligne ; tant qu'elle n'existe pas, l'API renvoie
-- les coordonnées validées par défaut. Chaque modification est tracée dans platform_audit.

CREATE TABLE platform_contacts (
  id         boolean PRIMARY KEY DEFAULT true CHECK (id),
  contacts   jsonb NOT NULL CHECK (jsonb_typeof(contacts) = 'object'),
  updated_by uuid NOT NULL REFERENCES platform_admins (id),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER platform_contacts_no_delete BEFORE DELETE ON platform_contacts
  FOR EACH ROW EXECUTE FUNCTION no_delete();
CREATE TRIGGER platform_contacts_no_truncate BEFORE TRUNCATE ON platform_contacts
  FOR EACH STATEMENT EXECUTE FUNCTION no_delete();
