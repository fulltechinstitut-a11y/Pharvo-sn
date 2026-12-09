-- S8 : passation de caisse (PRD Epic C, cahier des charges §3 ; ADR-0013).
-- La caisse ne ferme pas : dans une même opération, la session du sortant se termine (comptée
-- par lui) et celle de l'entrant commence (avec le montant compté par l'entrant).

CREATE TABLE cash_handovers (
  -- Identifiant de l'opération « passation » au journal (choisi par le poste).
  id                    uuid PRIMARY KEY REFERENCES operations (id),
  tenant_id             uuid NOT NULL REFERENCES tenants (id),
  drawer_id             uuid NOT NULL,
  device_id             uuid NOT NULL,
  from_session_id       uuid NOT NULL,
  to_session_id         uuid NOT NULL,
  from_user_id          uuid NOT NULL,
  to_user_id            uuid NOT NULL,
  -- Montant attendu au moment de la passation (figé).
  expected_xof          bigint NOT NULL,
  outgoing_counted_xof  bigint NOT NULL CHECK (outgoing_counted_xof >= 0),
  outgoing_count        jsonb,
  outgoing_note         text CHECK (outgoing_note IS NULL OR length(outgoing_note) <= 300),
  incoming_counted_xof  bigint NOT NULL CHECK (incoming_counted_xof >= 0),
  incoming_count        jsonb,
  incoming_note         text CHECK (incoming_note IS NULL OR length(incoming_note) <= 300),
  status                text NOT NULL CHECK (status IN ('accepted', 'reserved')),
  created_at            timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (from_session_id),
  UNIQUE (to_session_id),
  FOREIGN KEY (tenant_id, drawer_id) REFERENCES cash_drawers (tenant_id, id),
  FOREIGN KEY (tenant_id, device_id) REFERENCES devices (tenant_id, id),
  FOREIGN KEY (tenant_id, from_session_id) REFERENCES cash_sessions (tenant_id, id),
  FOREIGN KEY (tenant_id, to_session_id) REFERENCES cash_sessions (tenant_id, id),
  FOREIGN KEY (tenant_id, from_user_id) REFERENCES users (tenant_id, id),
  FOREIGN KEY (tenant_id, to_user_id) REFERENCES users (tenant_id, id),
  CHECK (from_user_id <> to_user_id),
  -- Comptes différents : réserve obligatoirement expliquée.
  CHECK (incoming_counted_xof = outgoing_counted_xof
         OR (status = 'reserved' AND length(trim(incoming_note)) >= 3))
);
CREATE INDEX cash_handovers_recent ON cash_handovers (tenant_id, created_at DESC);

CREATE TRIGGER cash_handovers_append_only BEFORE UPDATE OR DELETE ON cash_handovers
  FOR EACH ROW EXECUTE FUNCTION append_only_row();
CREATE TRIGGER cash_handovers_no_truncate BEFORE TRUNCATE ON cash_handovers
  FOR EACH STATEMENT EXECUTE FUNCTION no_delete();

ALTER TABLE cash_handovers ENABLE ROW LEVEL SECURITY;
ALTER TABLE cash_handovers FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON cash_handovers USING (tenant_id = current_tenant_id())
  WITH CHECK (tenant_id = current_tenant_id());
GRANT SELECT, INSERT ON cash_handovers TO pharvo_app;

-- Rapport de journée : sessions et ventes par date.
CREATE INDEX IF NOT EXISTS cash_sessions_closed ON cash_sessions (tenant_id, closed_at)
  WHERE closed_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS sales_created ON sales (tenant_id, created_at);
