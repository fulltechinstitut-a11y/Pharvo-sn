-- S1 : journal d'opérations append-only, chaînage de hachages et isolation des officines (ADR-0002).

-- Rôle applicatif : l'API exécute chaque transaction métier sous ce rôle (SET LOCAL ROLE),
-- ce qui soumet toutes les requêtes à la Row-Level Security. Il n'a ni UPDATE ni DELETE sur le journal.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'pharvo_app') THEN
    CREATE ROLE pharvo_app NOLOGIN;
  END IF;
END
$$;
GRANT pharvo_app TO CURRENT_USER;
GRANT USAGE ON SCHEMA public TO pharvo_app;

-- Officine courante, positionnée par l'API dans chaque transaction (set_config(..., true)).
CREATE FUNCTION current_tenant_id() RETURNS uuid
  LANGUAGE sql STABLE
  AS $$ SELECT NULLIF(current_setting('app.tenant_id', true), '')::uuid $$;

-- Officines -------------------------------------------------------------------------------
CREATE TABLE tenants (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name        text NOT NULL CHECK (length(trim(name)) > 0),
  timezone    text NOT NULL DEFAULT 'Africa/Dakar',
  created_at  timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenants FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_self ON tenants FOR SELECT USING (id = current_tenant_id());
GRANT SELECT ON tenants TO pharvo_app;

-- Tête de chaîne par officine : sérialise les ajouts et porte le dernier hachage.
CREATE TABLE tenant_chain_heads (
  tenant_id  uuid PRIMARY KEY REFERENCES tenants (id),
  last_seq   bigint NOT NULL DEFAULT 0,
  last_hash  char(64) NOT NULL DEFAULT repeat('0', 64)
);
ALTER TABLE tenant_chain_heads ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_chain_heads FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON tenant_chain_heads
  USING (tenant_id = current_tenant_id())
  WITH CHECK (tenant_id = current_tenant_id());
GRANT SELECT, UPDATE ON tenant_chain_heads TO pharvo_app;

-- Journal d'opérations --------------------------------------------------------------------
CREATE TABLE operations (
  id                   uuid PRIMARY KEY,                 -- généré par le poste (idempotence)
  tenant_id            uuid NOT NULL REFERENCES tenants (id),
  seq                  bigint NOT NULL CHECK (seq > 0),  -- rang dans la chaîne de l'officine
  type                 text NOT NULL CHECK (length(type) > 0),
  author_id            uuid NOT NULL,
  device_id            uuid NOT NULL,
  cash_session_id      uuid,
  local_ts             timestamptz NOT NULL,
  server_ts            timestamptz NOT NULL,
  amount_xof           bigint,
  linked_operation_id  uuid,
  reason               text CHECK (reason IS NULL OR length(reason) <= 500),
  payload              jsonb NOT NULL DEFAULT '{}'::jsonb,
  prev_hash            char(64) NOT NULL,
  hash                 char(64) NOT NULL,
  UNIQUE (tenant_id, seq),
  UNIQUE (tenant_id, id),
  -- Une contre-opération référence une opération de la même officine…
  FOREIGN KEY (tenant_id, linked_operation_id) REFERENCES operations (tenant_id, id),
  -- … et porte toujours un motif.
  CONSTRAINT counter_operation_has_reason CHECK (
    linked_operation_id IS NULL OR (reason IS NOT NULL AND length(trim(reason)) > 0)
  )
);
CREATE INDEX operations_tenant_server_ts ON operations (tenant_id, server_ts);
CREATE INDEX operations_tenant_linked ON operations (tenant_id, linked_operation_id)
  WHERE linked_operation_id IS NOT NULL;

ALTER TABLE operations ENABLE ROW LEVEL SECURITY;
ALTER TABLE operations FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_read ON operations FOR SELECT USING (tenant_id = current_tenant_id());
CREATE POLICY tenant_append ON operations FOR INSERT WITH CHECK (tenant_id = current_tenant_id());
GRANT SELECT, INSERT ON operations TO pharvo_app;

-- Append-only : refus de toute modification, quel que soit le rôle (le propriétaire compris).
CREATE FUNCTION operations_append_only() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  RAISE EXCEPTION 'Journal append-only : % interdit sur operations', TG_OP
    USING ERRCODE = 'insufficient_privilege';
END
$$;
CREATE TRIGGER operations_no_update_delete
  BEFORE UPDATE OR DELETE ON operations
  FOR EACH ROW EXECUTE FUNCTION operations_append_only();
CREATE TRIGGER operations_no_truncate
  BEFORE TRUNCATE ON operations
  FOR EACH STATEMENT EXECUTE FUNCTION operations_append_only();
