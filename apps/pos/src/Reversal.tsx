import {
  discountedRefund,
  OTHER_REASON,
  PAYMENT_METHOD_LABELS,
  REFUND_ORDER,
  type PaymentMethod,
  type ReversalKind,
} from '@pharvo/domain';
import { useState } from 'react';
import { ApiError, get, post } from './api';
import { fmtXof } from './Cash';
import { Button, ErrorBox, inputClass, useAction } from './ui';

interface SaleSummary {
  id: string;
  saleNo: number;
  createdAt: string;
  totalXof: number;
}

interface Reversible {
  saleId: string;
  saleNo: number;
  deadline: string;
  expired: boolean;
  reasons: string[];
  /** Ticket remisé (ADR-0019) : le montant rendu est calculé au prorata du net payé. */
  grossXof?: number;
  netXof?: number;
  refundableXof?: number;
  lines: {
    lineNo: number;
    productName: string;
    quantity: number;
    unitPriceXof: number;
    reversedQuantity: number;
  }[];
}

interface RequestResult {
  status: 'pending' | 'approved' | 'rejected';
  amountXof: number;
  refunds: Partial<Record<PaymentMethod, number>>;
}

/** Ce que la personne au comptoir doit faire, moyen par moyen. */
export function refundInstruction(method: PaymentMethod, amountXof: number): string {
  if (method === 'cash') return `Rendez ${fmtXof(amountXof)} en espèces au client.`;
  if (method === 'credit') return `${fmtXof(amountXof)} retirés de la dette du client.`;
  return `${fmtXof(amountXof)} à rembourser au client par ${PAYMENT_METHOD_LABELS[method]}.`;
}

/**
 * Annulation ou retour d'un ticket (S9, ADR-0018) : la vente n'est jamais modifiée, une
 * contre-opération motivée la compense. Au-delà du seuil, une autre personne habilitée valide.
 */
export function ReversalDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  // Même identifiant à chaque nouvel essai : la demande n'est jamais créée deux fois.
  const [clientRequestId] = useState(() => crypto.randomUUID());
  const [ticketNo, setTicketNo] = useState('');
  const [sale, setSale] = useState<SaleSummary | null>(null);
  const [info, setInfo] = useState<Reversible | null>(null);
  const [kind, setKind] = useState<ReversalKind>('cancel');
  const [qty, setQty] = useState<Record<number, string>>({});
  const [reason, setReason] = useState('');
  const [comment, setComment] = useState('');
  const [result, setResult] = useState<RequestResult | null>(null);
  const { busy, error, run } = useAction();

  const find = () =>
    void run(async () => {
      const no = Number(ticketNo.trim());
      if (!Number.isSafeInteger(no) || no < 1) throw new Error('Numéro de ticket invalide');
      const [found] = await get<SaleSummary[]>(`/sales?no=${no}`);
      if (!found) throw new Error(`Ticket n° ${no} introuvable`);
      const r = await get<Reversible>(`/reversals/sales/${found.id}`);
      setSale(found);
      setInfo(r);
      setReason(r.reasons[0] ?? '');
    });

  const left = (l: Reversible['lines'][number]) => l.quantity - l.reversedQuantity;
  const untouched = info?.lines.every((l) => l.reversedQuantity === 0) ?? false;
  const chosen =
    info?.lines
      .map((l) => ({ line: l, n: Number(qty[l.lineNo] ?? 0) }))
      .filter((x) => Number.isSafeInteger(x.n) && x.n > 0) ?? [];
  const grossChosen =
    kind === 'cancel'
      ? (info?.lines.reduce((s, l) => s + l.quantity * l.unitPriceXof, 0) ?? 0)
      : chosen.reduce((s, x) => s + x.n * x.line.unitPriceXof, 0);
  const completes =
    kind === 'cancel' ||
    (info?.lines.every(
      (l) =>
        l.reversedQuantity + (chosen.find((x) => x.line.lineNo === l.lineNo)?.n ?? 0) ===
        l.quantity,
    ) ??
      false);
  const amount =
    info && info.grossXof !== undefined && info.netXof !== undefined && grossChosen > 0
      ? discountedRefund(
          grossChosen,
          { grossXof: info.grossXof, netXof: info.netXof },
          info.refundableXof ?? info.netXof,
          completes,
        )
      : grossChosen;
  const tooMany = chosen.some((x) => x.n > left(x.line));
  const needsComment = reason === OTHER_REASON && !comment.trim();

  const submit = () =>
    void run(async () => {
      try {
        const r = await post<RequestResult>(`/reversals/sales/${info!.saleId}`, {
          clientRequestId,
          kind,
          ...(kind === 'return'
            ? { lines: chosen.map((x) => ({ lineNo: x.line.lineNo, quantity: x.n })) }
            : {}),
          reason,
          ...(comment.trim() ? { comment: comment.trim() } : {}),
        });
        setResult(r);
        onDone();
      } catch (e) {
        if (e instanceof ApiError && e.status === 403) {
          throw new Error(
            'Montant au-delà de ce que votre rôle permet d’annuler : demandez à un pharmacien habilité.',
          );
        }
        throw e;
      }
    });

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="reversal-title"
      className="fixed inset-0 z-20 grid place-items-center overflow-y-auto bg-slate-900/50 p-3"
    >
      <div className="w-full max-w-lg space-y-4 rounded-2xl bg-white p-5 shadow-xl sm:p-6">
        <h2 id="reversal-title" className="text-lg font-semibold">
          Annuler ou rembourser un ticket
        </h2>
        {result ? (
          <>
            {result.status === 'approved' ? (
              <div className="space-y-2 rounded-lg bg-emerald-50 p-3 text-emerald-900 ring-1 ring-emerald-200">
                <p className="font-semibold">
                  Contre-opération enregistrée ({fmtXof(result.amountXof)}).
                </p>
                <ul className="list-disc space-y-1 pl-5 text-sm">
                  {REFUND_ORDER.filter((m) => (result.refunds[m] ?? 0) > 0).map((m) => (
                    <li key={m}>{refundInstruction(m, result.refunds[m]!)}</li>
                  ))}
                  <li>Remettez les produits rendus en rayon : le stock est déjà corrigé.</li>
                </ul>
              </div>
            ) : (
              <p className="rounded-lg bg-amber-50 p-3 text-amber-900 ring-1 ring-amber-200">
                Demande envoyée ({fmtXof(result.amountXof)}). Au-delà du seuil, une autre personne
                habilitée doit la valider dans le back-office (« Validations en attente »). Ne
                rendez rien au client pour l’instant.
              </p>
            )}
            <div className="flex justify-end">
              <Button autoFocus onClick={onClose}>
                Terminer
              </Button>
            </div>
          </>
        ) : !info || !sale ? (
          <>
            <label className="block text-sm font-medium">
              Numéro du ticket
              <input
                autoFocus
                inputMode="numeric"
                className={`${inputClass} mt-1`}
                value={ticketNo}
                onChange={(e) => setTicketNo(e.target.value.replace(/\D/g, ''))}
                onKeyDown={(e) => e.key === 'Enter' && ticketNo && find()}
              />
            </label>
            <ErrorBox error={error} />
            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <Button variant="secondary" onClick={onClose} disabled={busy}>
                Fermer
              </Button>
              <Button disabled={busy || !ticketNo} onClick={find}>
                {busy ? 'Recherche…' : 'Retrouver le ticket'}
              </Button>
            </div>
          </>
        ) : (
          <>
            <p className="text-sm text-slate-600">
              Ticket n° {sale.saleNo} du{' '}
              {new Date(sale.createdAt).toLocaleString('fr-FR', { timeZone: 'Africa/Dakar' })} ·{' '}
              {fmtXof(sale.totalXof)}
            </p>
            {info.expired ? (
              <p className="rounded-lg bg-red-50 p-3 text-sm text-red-800 ring-1 ring-red-200">
                Ce ticket a dépassé le délai fixé par l’officine : il ne peut plus être annulé ni
                remboursé.
              </p>
            ) : (
              <>
                <fieldset className="flex flex-wrap gap-2">
                  <legend className="sr-only">Type d’opération</legend>
                  {(
                    [
                      ['cancel', 'Annuler tout le ticket'],
                      ['return', 'Rendre une partie'],
                    ] as const
                  ).map(([k, label]) => (
                    <label
                      key={k}
                      className={`cursor-pointer rounded-lg px-3 py-2 text-sm ring-1 ${
                        kind === k ? 'bg-pharvo-50 ring-pharvo-600' : 'ring-slate-300'
                      } ${k === 'cancel' && !untouched ? 'opacity-50' : ''}`}
                    >
                      <input
                        type="radio"
                        name="reversal-kind"
                        className="sr-only"
                        checked={kind === k}
                        disabled={k === 'cancel' && !untouched}
                        onChange={() => setKind(k)}
                      />
                      {label}
                    </label>
                  ))}
                </fieldset>
                <ul className="divide-y divide-slate-100 text-sm">
                  {info.lines.map((l) => (
                    <li key={l.lineNo} className="flex items-center justify-between gap-3 py-2">
                      <span className="min-w-0">
                        <span className="font-medium break-words">{l.productName}</span>
                        <span className="block text-slate-500">
                          {l.quantity} × {fmtXof(l.unitPriceXof)}
                          {l.reversedQuantity > 0 && ` · ${l.reversedQuantity} déjà rendu(s)`}
                        </span>
                      </span>
                      {kind === 'return' && (
                        <input
                          aria-label={`Quantité rendue : ${l.productName}`}
                          inputMode="numeric"
                          disabled={left(l) === 0}
                          placeholder={`0 à ${left(l)}`}
                          className={`${inputClass} w-24 shrink-0 text-right`}
                          value={qty[l.lineNo] ?? ''}
                          onChange={(e) =>
                            setQty({ ...qty, [l.lineNo]: e.target.value.replace(/\D/g, '') })
                          }
                        />
                      )}
                    </li>
                  ))}
                </ul>
                {tooMany && (
                  <p className="text-sm text-amber-800">
                    Quantité supérieure à ce qui peut encore être rendu.
                  </p>
                )}
                <label className="block text-sm font-medium">
                  Motif
                  <select
                    className={`${inputClass} mt-1`}
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                  >
                    {info.reasons.map((r) => (
                      <option key={r}>{r}</option>
                    ))}
                  </select>
                </label>
                <label className="block text-sm font-medium">
                  Commentaire{reason === OTHER_REASON ? ' (obligatoire)' : ' (facultatif)'}
                  <input
                    className={`${inputClass} mt-1`}
                    maxLength={280}
                    value={comment}
                    onChange={(e) => setComment(e.target.value)}
                  />
                </label>
                <p className="text-right text-lg font-semibold" aria-label="Montant à rendre">
                  {fmtXof(amount)}
                </p>
              </>
            )}
            <ErrorBox error={error} />
            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <Button variant="secondary" onClick={onClose} disabled={busy}>
                Fermer
              </Button>
              {!info.expired && (
                <Button
                  disabled={busy || amount === 0 || tooMany || needsComment || !reason}
                  onClick={submit}
                >
                  {busy ? 'Envoi…' : kind === 'cancel' ? 'Annuler le ticket' : 'Rembourser'}
                </Button>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
