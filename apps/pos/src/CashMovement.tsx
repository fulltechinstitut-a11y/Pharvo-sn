import {
  CASH_MOVEMENT_KIND_LABELS,
  CASH_MOVEMENT_KINDS,
  isCashOutflow,
  OTHER_REASON,
  type CashMovementKind,
  type CashMovementSettings,
} from '@pharvo/domain';
import { useEffect, useState } from 'react';
import { ApiError, get, post } from './api';
import { fmtXof } from './Cash';
import { Button, ErrorBox, errorMessage, inputClass } from './ui';

interface Movement {
  id: string;
  kind: CashMovementKind;
  amountXof: number;
  reason: string;
  approvedByName: string | null;
}

const DONE_TEXT: Record<CashMovementKind, string> = {
  in: 'Mettez l’argent dans le tiroir.',
  out: 'Vous pouvez sortir l’argent du tiroir.',
  deposit: 'Vous pouvez sortir l’argent et le déposer.',
};

/**
 * Entrée, sortie ou dépôt de caisse (ADR-0020). Au-delà du seuil, une sortie ou un dépôt est
 * validé ici même par une autre personne habilitée : l'argent ne sort qu'après.
 */
export function CashMovementDialog({
  availableXof,
  onClose,
  onDone,
}: {
  /** Espèces attendues dans le tiroir : une sortie ne peut pas les dépasser. */
  availableXof: number;
  onClose: () => void;
  onDone: () => void;
}) {
  // Même identifiant à chaque nouvel essai : le mouvement n'est jamais enregistré deux fois.
  const [clientMovementId] = useState(() => crypto.randomUUID());
  const [settings, setSettings] = useState<CashMovementSettings | null>(null);
  const [kind, setKind] = useState<CashMovementKind>('out');
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const [comment, setComment] = useState('');
  const [needsApproval, setNeedsApproval] = useState(false);
  const [login, setLogin] = useState('');
  const [secret, setSecret] = useState('');
  const [done, setDone] = useState<Movement | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    get<CashMovementSettings>('/cash/movements/settings')
      .then(setSettings)
      .catch((e: unknown) => setError(errorMessage(e)));
  }, []);
  const reasons = settings?.reasons[kind] ?? [];
  useEffect(() => {
    setReason(settings?.reasons[kind][0] ?? '');
  }, [kind, settings]);

  const value = Number(amount);
  const validAmount = amount !== '' && Number.isSafeInteger(value) && value > 0;
  const tooMuch = validAmount && isCashOutflow(kind) && value > availableXof;
  const overThreshold =
    validAmount && isCashOutflow(kind) && settings !== null && value > settings.outAboveXof;
  const needsComment = reason === OTHER_REASON && !comment.trim();
  const locked = needsApproval; // une fois la validation demandée, le mouvement ne change plus

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const m = await post<Movement>('/cash/movements', {
        clientMovementId,
        kind,
        amountXof: value,
        reason,
        ...(comment.trim() ? { comment: comment.trim() } : {}),
        approver: needsApproval ? { login, secret } : null,
      });
      setDone(m);
      onDone();
    } catch (e) {
      if (e instanceof ApiError && e.code === 'cash_movement_approval_required') {
        setNeedsApproval(true);
      } else {
        setError(errorMessage(e));
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="movement-title"
      className="fixed inset-0 z-20 grid place-items-center overflow-y-auto bg-slate-900/50 p-3"
    >
      <form
        className="w-full max-w-md space-y-4 rounded-2xl bg-white p-5 shadow-xl sm:p-6"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <h2 id="movement-title" className="text-lg font-semibold">
          Entrée ou sortie de caisse
        </h2>
        {done ? (
          <>
            <div className="space-y-1 rounded-lg bg-emerald-50 p-3 text-emerald-900 ring-1 ring-emerald-200">
              <p className="font-semibold">
                {CASH_MOVEMENT_KIND_LABELS[done.kind]} de {fmtXof(done.amountXof)} enregistrée.
              </p>
              <p className="text-sm">
                {DONE_TEXT[done.kind]} Motif : {done.reason}.
                {done.approvedByName ? ` Validée par ${done.approvedByName}.` : ''}
              </p>
            </div>
            <div className="flex justify-end">
              <Button autoFocus onClick={onClose}>
                Terminer
              </Button>
            </div>
          </>
        ) : (
          <>
            <fieldset className="flex flex-wrap gap-2" disabled={locked}>
              <legend className="sr-only">Type de mouvement</legend>
              {CASH_MOVEMENT_KINDS.map((k) => (
                <label
                  key={k}
                  className={`cursor-pointer rounded-lg px-3 py-2 text-sm ring-1 ${
                    kind === k ? 'bg-pharvo-50 ring-pharvo-600' : 'ring-slate-300'
                  }`}
                >
                  <input
                    type="radio"
                    name="movement-kind"
                    className="sr-only"
                    checked={kind === k}
                    onChange={() => setKind(k)}
                  />
                  {CASH_MOVEMENT_KIND_LABELS[k]}
                </label>
              ))}
            </fieldset>
            <label className="block text-sm font-medium">
              Montant (F CFA)
              <input
                autoFocus
                inputMode="numeric"
                className={`${inputClass} mt-1`}
                disabled={locked}
                value={amount}
                onChange={(e) => setAmount(e.target.value.replace(/\D/g, ''))}
              />
            </label>
            <label className="block text-sm font-medium">
              Motif
              <select
                className={`${inputClass} mt-1`}
                disabled={locked || !settings}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
              >
                {reasons.map((r) => (
                  <option key={r}>{r}</option>
                ))}
              </select>
            </label>
            <label className="block text-sm font-medium">
              Commentaire {reason === OTHER_REASON ? '(obligatoire)' : '(facultatif)'}
              <input
                className={`${inputClass} mt-1`}
                maxLength={280}
                disabled={locked}
                value={comment}
                onChange={(e) => setComment(e.target.value)}
              />
            </label>
            {tooMuch && (
              <p className="text-sm text-red-700">
                Il n’y a que {fmtXof(availableXof)} d’espèces attendues dans la caisse.
              </p>
            )}
            {overThreshold && !needsApproval && !tooMuch && (
              <p className="text-sm text-amber-800">
                Au-delà de {fmtXof(settings!.outAboveXof)}, une autre personne habilitée devra
                valider.
              </p>
            )}
            {needsApproval && (
              <div className="space-y-3 rounded-lg bg-amber-50 p-3 ring-1 ring-amber-200">
                <p className="text-sm text-amber-900">
                  {kind === 'deposit' ? 'Ce dépôt' : 'Cette sortie'} dépasse le seuil de l’officine.
                  Une autre personne habilitée la valide en saisissant ses identifiants ; n’ouvrez
                  pas le tiroir avant.
                </p>
                <label className="block text-sm font-medium">
                  Identifiant de la personne qui valide
                  <input
                    autoFocus
                    autoComplete="off"
                    className={`${inputClass} mt-1`}
                    value={login}
                    onChange={(e) => setLogin(e.target.value)}
                  />
                </label>
                <label className="block text-sm font-medium">
                  Son PIN ou mot de passe
                  <input
                    type="password"
                    autoComplete="off"
                    className={`${inputClass} mt-1`}
                    value={secret}
                    onChange={(e) => setSecret(e.target.value)}
                  />
                </label>
              </div>
            )}
            <ErrorBox error={error} />
            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <Button variant="secondary" onClick={onClose} disabled={busy}>
                Annuler
              </Button>
              <Button
                type="submit"
                disabled={
                  busy ||
                  !settings ||
                  !validAmount ||
                  tooMuch ||
                  !reason ||
                  needsComment ||
                  (needsApproval && (!login || !secret))
                }
              >
                {busy ? 'Enregistrement…' : needsApproval ? 'Valider' : 'Enregistrer'}
              </Button>
            </div>
          </>
        )}
      </form>
    </div>
  );
}
