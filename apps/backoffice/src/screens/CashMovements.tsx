import {
  CASH_MOVEMENT_KIND_LABELS,
  CASH_MOVEMENT_KINDS,
  OTHER_REASON,
  type CashMovementKind,
  type CashMovementSettings,
} from '@pharvo/domain';
import { useEffect, useState } from 'react';
import { get, post } from '../api';
import {
  Badge,
  Button,
  Card,
  ErrorBox,
  Field,
  formatDate,
  formatXof,
  inputClass,
  useAction,
  useResource,
} from '../ui';

interface CashMovement {
  id: string;
  drawerName: string;
  kind: CashMovementKind;
  amountXof: number;
  reason: string;
  comment: string | null;
  createdByName: string;
  approvedByName: string | null;
  deviceName: string;
  createdAt: string;
}

const TONE: Record<CashMovementKind, 'green' | 'amber' | 'teal'> = {
  in: 'green',
  out: 'amber',
  deposit: 'teal',
};

/** Derniers mouvements de caisse (ADR-0020) : qui, combien, pourquoi, validé par qui. */
export function CashMovementsSection() {
  const list = useResource(() => get<CashMovement[]>('/cash/movements?limit=50'));
  return (
    <section className="mb-8">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold">Entrées, sorties et dépôts</h2>
        <Button variant="secondary" onClick={list.reload}>
          Actualiser
        </Button>
      </div>
      <ErrorBox error={list.error} />
      {list.data?.length === 0 ? (
        <Card className="p-6 text-center text-sm text-slate-500">
          Aucun mouvement de caisse pour l’instant.
        </Card>
      ) : (
        <Card className="divide-y divide-slate-100">
          {list.data?.map((m) => (
            <div
              key={m.id}
              className="flex flex-wrap items-start justify-between gap-2 p-3 text-sm"
            >
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone={TONE[m.kind]}>{CASH_MOVEMENT_KIND_LABELS[m.kind]}</Badge>
                  <span className="font-medium break-words">{m.reason}</span>
                </div>
                <div className="mt-1 text-slate-500">
                  {m.drawerName} · {m.createdByName}
                  {m.approvedByName ? `, validé par ${m.approvedByName}` : ''} ·{' '}
                  {formatDate(m.createdAt)}
                </div>
                {m.comment && <div className="break-words text-slate-600">« {m.comment} »</div>}
              </div>
              <div className="shrink-0 text-right font-semibold">
                {m.kind === 'in' ? '+' : '−'}
                {formatXof(m.amountXof)}
              </div>
            </div>
          ))}
        </Card>
      )}
    </section>
  );
}

/** Réglages : seuil de seconde validation des sorties et dépôts, motifs par type. */
export function CashMovementSettingsCard() {
  const current = useResource(() => get<CashMovementSettings>('/cash/movements/settings'));
  const [above, setAbove] = useState('');
  const [reasons, setReasons] = useState<Record<CashMovementKind, string>>({
    in: '',
    out: '',
    deposit: '',
  });
  const [saved, setSaved] = useState(false);
  const { busy, error, run } = useAction();
  useEffect(() => {
    if (!current.data) return;
    setAbove(String(current.data.outAboveXof));
    setReasons({
      in: current.data.reasons.in.join('\n'),
      out: current.data.reasons.out.join('\n'),
      deposit: current.data.reasons.deposit.join('\n'),
    });
  }, [current.data]);
  const lines = (v: string) =>
    v
      .split('\n')
      .map((r) => r.trim())
      .filter(Boolean);

  return (
    <Card className="mb-8 space-y-4 p-4">
      <div>
        <h2 className="font-semibold">Règles des entrées et sorties de caisse</h2>
        <p className="text-sm text-slate-500">
          Au-delà du seuil, une sortie ou un dépôt est validé au poste par une autre personne
          habilitée (identifiant et code). Une entrée n’en demande jamais. Un rôle peut fixer son
          propre seuil. Le titulaire n’est pas soumis au seuil.
        </p>
      </div>
      <ErrorBox error={current.error} />
      <Field label="Sortie ou dépôt : seconde validation au-delà de (F CFA)">
        <input
          className={inputClass}
          inputMode="numeric"
          value={above}
          onChange={(e) => {
            setSaved(false);
            setAbove(e.target.value.replace(/\D/g, ''));
          }}
        />
      </Field>
      <div className="grid gap-4 md:grid-cols-3">
        {CASH_MOVEMENT_KINDS.map((k) => (
          <Field
            key={k}
            label={`Motifs : ${CASH_MOVEMENT_KIND_LABELS[k].toLowerCase()}`}
            hint={`Un par ligne. « ${OTHER_REASON} » impose un commentaire.`}
          >
            <textarea
              className={inputClass}
              rows={5}
              value={reasons[k]}
              onChange={(e) => {
                setSaved(false);
                setReasons({ ...reasons, [k]: e.target.value });
              }}
            />
          </Field>
        ))}
      </div>
      <ErrorBox error={error} />
      <div className="flex items-center justify-end gap-3">
        {saved && <span className="text-sm text-emerald-700">Règles enregistrées.</span>}
        <Button
          disabled={busy || !current.data || above === ''}
          onClick={() =>
            void run(async () => {
              await post('/cash/movements/settings', {
                outAboveXof: Number(above),
                reasons: {
                  in: lines(reasons.in),
                  out: lines(reasons.out),
                  deposit: lines(reasons.deposit),
                },
              });
              setSaved(true);
              current.reload();
            })
          }
        >
          Enregistrer les règles des mouvements de caisse
        </Button>
      </div>
    </Card>
  );
}
