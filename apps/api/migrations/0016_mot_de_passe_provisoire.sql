-- ADR-0017 : un mot de passe choisi par quelqu'un d'autre (titulaire, administration PHARVO)
-- est provisoire ; son titulaire le remplace à la première connexion au back-office.
ALTER TABLE users ADD COLUMN must_change_password boolean NOT NULL DEFAULT false;

-- Comptes existants : tous ont reçu un mot de passe choisi par quelqu'un d'autre.
UPDATE users SET must_change_password = true;
