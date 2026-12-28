import {
  CASH_MOVEMENT_KIND_LABELS,
  CASH_MOVEMENT_KINDS,
  isCashOutflow,
  OTHER_REASON,
  type CashMovementKind,
  type CashMovementSettings,
} from '@pharvo/domain';
import { useState, type FormEvent } from 'react';
import { ApiError, get, post } from '../api';
import {
  Button,
  ErrorBox,
  Field,
  formatXof,
  inputClass,
  Modal,
  Notice,
  useAction,
  useResource,
} from '../ui';
import { AmountField, toInt } from './cashForm';

/**
 * Entrée, sortie ou dépôt dans sa caisse depuis le back-office (ADR-0020, ADR-0034). Au-delà du
 * seuil, une autre personne habilitée valide ici même : l'argent ne sort qu'après.
 */
export function MovementDialog({
  drawerName,
  availableXof,
  onClose,
  onDone,
}: {
  drawerName: string;
  /** Espèces attendues dans le tiroir : une sortie ne peut pas les dépasser. */
  availableXof: number;
  onClose: () => void;
  onDone: () => void;
}) {
  const settings = useResource(() => get<CashMovementSettings>('/cash/movements/settings'));
  // Même identifiant à chaque nouvel essai : le mouvement n'est jamais enregistré deux fois.
  const [clientMovementId] = useState(() => crypto.randomUUID());
  const [kind, setKind] = useState<CashMovementKind>('out');
  const [amount, setAmount] = useState('');
  const [reasonChoice, setReason] = useState('');
  const [comment, setComment] = useState('');
  // Une fois la validation demandée, le mouvement ne change plus.
  const [needsApproval, setNeedsApproval] = useState(false);
  const [login, setLogin] = useState('');
  const [secret, setSecret] = useState('');
  const { busy, error, setError, run } = useAction();
  const reasons = settings.data?.reasons[kind] ?? [];
  const reason = reasons.includes(reasonChoice) ? reasonChoice : (reasons[0] ?? '');

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const amountXof = toInt(amount);
    if (!amountXof) return setError('Indiquez le montant');
    if (isCashOutflow(kind) && amountXof > availableXof) {
      return setError(`Il n’y a que ${formatXof(availableXof)} attendus dans la caisse`);
    }
    if (reason === OTHER_REASON && !comment.trim()) return setError('Ajoutez un commentaire');
    if (needsApproval && (!login.trim() || !secret)) {
      return setError('Identifiant et code de la personne qui valide obligatoires');
    }
    void run(async () => {
      try {
        await post('/cash/movements', {
          clientMovementId,
          kind,
          amountXof,
          reason,
          ...(comment.trim() ? { comment: comment.trim() } : {}),
          approver: needsApproval ? { login: login.trim(), secret } : null,
        });
      } catch (err) {
        if (err instanceof ApiError && err.code === 'cash_movement_approval_required') {
          return setNeedsApproval(true);
        }
        throw err;
      }
      onDone();
    });
  };

  return (
    <Modal title={`Entrée ou sortie : ${drawerName}`} onClose={onClose}>
      <form className="space-y-4" onSubmit={submit}>
        <fieldset className="space-y-4" disabled={needsApproval}>
          <Field label="Type">
            <select
              className={inputClass}
              value={kind}
              onChange={(e) => setKind(e.target.value as CashMovementKind)}
            >
              {CASH_MOVEMENT_KINDS.map((k) => (
                <option key={k} value={k}>
                  {CASH_MOVEMENT_KIND_LABELS[k]}
                </option>
              ))}
            </select>
          </Field>
          <AmountField label="Montant (F CFA)" value={amount} onChange={setAmount} />
          <Field label="Motif">
            <select
              className={inputClass}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            >
              {reasons.map((r) => (
                <option key={r}>{r}</option>
              ))}
            </select>
          </Field>
          <Field
            label={`Commentaire ${reason === OTHER_REASON ? '(obligatoire)' : '(facultatif)'}`}
          >
            <input
              className={inputClass}
              maxLength={280}
              value={comment}
              onChange={(e) => setComment(e.target.value)}
            />
          </Field>
        </fieldset>
        {needsApproval && (
          <>
            <Notice>
              Ce montant dépasse le seuil de l’officine : une autre personne habilitée doit valider.
              Ne sortez pas l’argent avant.
            </Notice>
            <Field label="Identifiant de la personne qui valide">
              <input
                className={inputClass}
                autoComplete="off"
                value={login}
                onChange={(e) => setLogin(e.target.value)}
              />
            </Field>
            <Field label="Son PIN ou mot de passe">
              <input
                type="password"
                className={inputClass}
                autoComplete="new-password"
                value={secret}
                onChange={(e) => setSecret(e.target.value)}
              />
            </Field>
          </>
        )}
        <ErrorBox error={error ?? settings.error} />
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            Annuler
          </Button>
          <Button type="submit" disabled={busy || !settings.data}>
            {needsApproval ? 'Valider' : 'Enregistrer'}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
