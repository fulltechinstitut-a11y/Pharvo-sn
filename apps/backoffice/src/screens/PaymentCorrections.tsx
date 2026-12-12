import {
  OTHER_REASON,
  PAYMENT_METHOD_LABELS,
  type PaymentCorrectionSettings,
  type SettlementMethod,
} from '@pharvo/domain';
import { useEffect, useState } from 'react';
import { get, post } from '../api';
import {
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

interface PaymentCorrection {
  id: string;
  saleNo: number;
  fromMethod: SettlementMethod;
  toMethod: SettlementMethod;
  amountXof: number;
  reference: string | null;
  reason: string;
  comment: string | null;
  createdByName: string;
  approvedByName: string | null;
  drawerName: string;
  createdAt: string;
}

/** Dernières corrections de moyen de paiement (ADR-0021). */
export function PaymentCorrectionsSection() {
  const list = useResource(() => get<PaymentCorrection[]>('/payment-corrections?limit=50'));
  return (
    <section className="mb-8">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold">Corrections de moyen de paiement</h2>
        <Button variant="secondary" onClick={list.reload}>
          Actualiser
        </Button>
      </div>
      <ErrorBox error={list.error} />
      {list.data?.length === 0 ? (
        <Card className="p-6 text-center text-sm text-slate-500">
          Aucune correction pour l’instant.
        </Card>
      ) : (
        <Card className="divide-y divide-slate-100">
          {list.data?.map((c) => (
            <div
              key={c.id}
              className="flex flex-wrap items-start justify-between gap-2 p-3 text-sm"
            >
              <div className="min-w-0">
                <div className="font-medium break-words">
                  Ticket n° {c.saleNo} : {PAYMENT_METHOD_LABELS[c.fromMethod]} →{' '}
                  {PAYMENT_METHOD_LABELS[c.toMethod]}
                  {c.reference ? ` (réf. ${c.reference})` : ''}
                </div>
                <div className="text-slate-500">
                  {c.reason} · {c.drawerName} · {c.createdByName}
                  {c.approvedByName ? `, validé par ${c.approvedByName}` : ''} ·{' '}
                  {formatDate(c.createdAt)}
                </div>
                {c.comment && <div className="break-words text-slate-600">« {c.comment} »</div>}
              </div>
              <div className="shrink-0 text-right font-semibold">{formatXof(c.amountXof)}</div>
            </div>
          ))}
        </Card>
      )}
    </section>
  );
}

/** Motifs proposés au poste pour corriger un moyen de paiement. */
export function PaymentCorrectionSettingsCard() {
  const current = useResource(() =>
    get<PaymentCorrectionSettings>('/payment-corrections/settings'),
  );
  const [reasons, setReasons] = useState('');
  const [saved, setSaved] = useState(false);
  const { busy, error, run } = useAction();
  useEffect(() => {
    if (current.data) setReasons(current.data.reasons.join('\n'));
  }, [current.data]);
  return (
    <Card className="mb-8 space-y-4 p-4">
      <div>
        <h2 className="font-semibold">Règles des corrections de moyen de paiement</h2>
        <p className="text-sm text-slate-500">
          Un ticket se corrige tant que sa caisse est ouverte. Quand les espèces baissent (espèces
          vers Wave, Orange Money ou carte), une autre personne habilitée valide au poste. Le crédit
          client ne se corrige pas ici.
        </p>
      </div>
      <ErrorBox error={current.error} />
      <Field
        label="Motifs de correction proposés"
        hint={`Un par ligne. « ${OTHER_REASON} » impose un commentaire.`}
      >
        <textarea
          className={inputClass}
          rows={5}
          value={reasons}
          onChange={(e) => {
            setSaved(false);
            setReasons(e.target.value);
          }}
        />
      </Field>
      <ErrorBox error={error} />
      <div className="flex items-center justify-end gap-3">
        {saved && <span className="text-sm text-emerald-700">Règles enregistrées.</span>}
        <Button
          disabled={busy || !current.data}
          onClick={() =>
            void run(async () => {
              await post('/payment-corrections/settings', {
                reasons: reasons
                  .split('\n')
                  .map((r) => r.trim())
                  .filter(Boolean),
              });
              setSaved(true);
              current.reload();
            })
          }
        >
          Enregistrer les motifs de correction
        </Button>
      </div>
    </Card>
  );
}
