-- S8 : suivi des écarts de caisse jusqu'à leur résolution (PRD C-02 / C-03 ; ADR-0014).
-- Une anomalie s'ouvre d'elle-même quand une session se termine avec un écart (fermeture ou
-- passation) ou quand l'entrant accepte la caisse « avec réserve ». Elle est justifiée par la
-- personne responsable puis close par une personne habilitée. Tout est en ajout seul : le statut
-- se déduit des événements, rien n'est modifié.

CREATE TABLE cash_anomalies (
  -- Identifiant de l'opération qui a terminé la session (fermeture ou passation).
  id                    uuid PRIMARY KEY REFERENCES operations (id),
  tenant_id             uuid NOT NULL REFERENCES tenants (id),
  cash_session_id       uuid NOT NULL,
  handover_id           uuid,
  drawer_id             uuid NOT NULL,
  -- L'écart reste au nom de la personne responsable de la session terminée.
  responsible_user_id   uuid NOT NULL,
  -- Entrant de la passation (concerné : il ne peut pas clore l'anomalie).
  incoming_user_id      uuid,
  expected_xof          bigint NOT NULL,
  counted_xof           bigint NOT NULL,
  -- Écart : compté par le responsable − attendu.
  gap_xof               bigint NOT NULL,
  reserved              boolean NOT NULL,
  -- Différence entre les deux comptes de la passation (entrant − sortant).
  count_difference_xof  bigint NOT NULL DEFAULT 0,
  -- Explication donnée sur le moment (note de fermeture ou réserve de l'entrant).
  initial_note          text CHECK (initial_note IS NULL OR length(initial_note) <= 300),
  created_at            timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (cash_session_id),
  FOREIGN KEY (tenant_id, cash_session_id) REFERENCES cash_sessions (tenant_id, id),
  FOREIGN KEY (tenant_id, handover_id) REFERENCES cash_handovers (tenant_id, id),
  FOREIGN KEY (tenant_id, drawer_id) REFERENCES cash_drawers (tenant_id, id),
  FOREIGN KEY (tenant_id, responsible_user_id) REFERENCES users (tenant_id, id),
  FOREIGN KEY (tenant_id, incoming_user_id) REFERENCES users (tenant_id, id),
  CHECK (gap_xof <> 0 OR reserved),
  CHECK ((handover_id IS NULL) = (incoming_user_id IS NULL)),
  CHECK (NOT reserved OR handover_id IS NOT NULL)
);
CREATE INDEX cash_anomalies_recent ON cash_anomalies (tenant_id, created_at DESC);
CREATE INDEX cash_anomalies_responsible ON cash_anomalies (tenant_id, responsible_user_id);

-- Justifications (du responsable) et conclusion (d'une personne habilitée).
-- L'identifiant est celui de l'opération au journal.
CREATE TABLE cash_anomaly_events (
  id          uuid PRIMARY KEY REFERENCES operations (id),
  tenant_id   uuid NOT NULL REFERENCES tenants (id),
  anomaly_id  uuid NOT NULL,
  kind        text NOT NULL CHECK (kind IN ('justification', 'resolution')),
  note        text NOT NULL CHECK (length(trim(note)) BETWEEN 3 AND 500),
  user_id     uuid NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, anomaly_id) REFERENCES cash_anomalies (tenant_id, id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES users (tenant_id, id)
);
-- Une seule conclusion par anomalie.
CREATE UNIQUE INDEX cash_anomaly_events_one_resolution ON cash_anomaly_events (anomaly_id)
  WHERE kind = 'resolution';
CREATE INDEX cash_anomaly_events_anomaly ON cash_anomaly_events (tenant_id, anomaly_id, created_at);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['cash_anomalies', 'cash_anomaly_events'] LOOP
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
GRANT SELECT, INSERT ON cash_anomalies, cash_anomaly_events TO pharvo_app;

-- Les écarts antérieurs ne sont pas repris : ils restent visibles dans le rapport de journée.
