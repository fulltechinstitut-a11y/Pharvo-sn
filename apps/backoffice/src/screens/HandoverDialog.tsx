import { useState, type FormEvent } from 'react';
import { post } from '../api';
import { Button, ErrorBox, Field, formatXof, inputClass, Modal, Notice, useAction } from '../ui';
import {
  AmountField,
  ElectronicFields,
  EMPTY_ELECTRONIC,
  parseElectronic,
  toInt,
} from './cashForm';
import { signedXof } from './Handovers';

interface Result {
  handover: {
    drawerName: string;
    deviceName: string;
    fromUserName: string;
    toUserName: string;
    expectedXof: number;
    outgoingCountedXof: number;
    incomingCountedXof: number;
    outgoingGapXof: number;
    status: 'accepted' | 'reserved';
  };
}

/**
 * Passation depuis le back-office (ADR-0013, ADR-0034), les deux personnes présentes : le sortant
 * compte, puis l'entrant s'identifie et recompte sans voir le chiffre du sortant.
 */
export function HandoverDialog({
  drawerName,
  onClose,
  onDone,
}: {
  drawerName: string;
  onClose: () => void;
  onDone: () => void;
}) {
  // Mêmes identifiants à chaque nouvel essai : une passation n'est jamais enregistrée deux fois.
  const [ids] = useState(() => ({
    clientHandoverId: crypto.randomUUID(),
    clientSessionId: crypto.randomUUID(),
  }));
  const [step, setStep] = useState<1 | 2>(1);
  const [outgoing, setOutgoing] = useState('');
  const [electronic, setElectronic] = useState(EMPTY_ELECTRONIC);
  const [note, setNote] = useState('');
  const [login, setLogin] = useState('');
  const [secret, setSecret] = useState('');
  const [incoming, setIncoming] = useState('');
  const [reserve, setReserve] = useState('');
  // Différence entre les deux comptes ; null : pas encore comparés, ou identiques.
  const [mismatch, setMismatch] = useState<number | null>(null);
  const [result, setResult] = useState<Result['handover'] | null>(null);
  const { busy, error, setError, run } = useAction();

  const next = (e: FormEvent) => {
    e.preventDefault();
    if (toInt(outgoing) === null) return setError('Indiquez l’argent compté');
    if (!parseElectronic(electronic)) return setError('Montant électronique invalide');
    setError(null);
    setStep(2);
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const out = toInt(outgoing)!;
    const inc = toInt(incoming);
    if (!login.trim() || !secret) return setError('Identifiant et code obligatoires');
    if (inc === null) return setError('Indiquez l’argent recompté');
    if (inc !== out && reserve.trim().length < 3) {
      setError(null);
      return setMismatch(inc - out);
    }
    void run(async () => {
      const r = await post<Result>('/cash/sessions/current/handover', {
        ...ids,
        outgoing: {
          countedXof: out,
          count: null,
          note: note.trim() || null,
          electronic: parseElectronic(electronic),
        },
        incomingUser: { login: login.trim(), secret },
        incoming: { countedXof: inc, count: null, note: inc === out ? null : reserve.trim() },
      });
      setResult(r.handover);
      onDone();
    });
  };

  if (result) {
    return (
      <Modal title={`${drawerName} passée à ${result.toUserName}`} onClose={onClose}>
        <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1 text-sm">
          <dt className="text-slate-500">Espèces attendues</dt>
          <dd className="text-right">{formatXof(result.expectedXof)}</dd>
          <dt className="text-slate-500">Compté par {result.fromUserName}</dt>
          <dd className="text-right">{formatXof(result.outgoingCountedXof)}</dd>
          <dt className="text-slate-500">Compté par {result.toUserName}</dt>
          <dd className="text-right">{formatXof(result.incomingCountedXof)}</dd>
          <dt className="font-medium">Écart de {result.fromUserName}</dt>
          <dd
            className={`text-right font-bold ${result.outgoingGapXof ? 'text-red-700' : 'text-emerald-700'}`}
          >
            {result.outgoingGapXof ? signedXof(result.outgoingGapXof) : 'Aucun'}
          </dd>
        </dl>
        <p className="text-sm text-slate-600">
          {result.toUserName} se connecte maintenant sur l’appareil « {result.deviceName} » pour
          vendre.
        </p>
        <div className="flex justify-end">
          <Button onClick={onClose}>Terminer</Button>
        </div>
      </Modal>
    );
  }

  return (
    <Modal title={`Passer ${drawerName}`} onClose={onClose}>
      {step === 1 ? (
        <form key="1" className="space-y-4" onSubmit={next}>
          <p className="text-sm font-medium text-pharvo-700">Étape 1 sur 2 : vous comptez</p>
          <AmountField
            label="Argent compté dans le tiroir (F CFA)"
            value={outgoing}
            onChange={setOutgoing}
          />
          <ElectronicFields value={electronic} onChange={setElectronic} />
          <Field label="Consignes (facultatif)">
            <input
              className={inputClass}
              maxLength={300}
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          </Field>
          <ErrorBox error={error} />
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={onClose}>
              Annuler
            </Button>
            <Button type="submit">Suivant</Button>
          </div>
        </form>
      ) : (
        <form key="2" className="space-y-4" onSubmit={submit}>
          <p className="text-sm font-medium text-pharvo-700">
            Étape 2 sur 2 : votre collègue recompte
          </p>
          <p className="text-sm text-slate-600">
            La personne qui reprend la caisse s’identifie et recompte elle-même le tiroir.
          </p>
          <Field label="Son identifiant">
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
          <AmountField
            label="Argent recompté (F CFA)"
            value={incoming}
            onChange={(v) => {
              setIncoming(v);
              setMismatch(null);
            }}
          />
          {mismatch !== null && (
            <>
              <Notice>
                Les deux comptes sont différents ({signedXof(mismatch)}). Recomptez ensemble, ou
                expliquez la différence pour continuer.
              </Notice>
              <Field label="Explication de la différence">
                <input
                  className={inputClass}
                  maxLength={300}
                  value={reserve}
                  onChange={(e) => setReserve(e.target.value)}
                />
              </Field>
            </>
          )}
          <ErrorBox error={error} />
          <div className="flex justify-end gap-2">
            <Button variant="secondary" disabled={busy} onClick={() => setStep(1)}>
              Retour
            </Button>
            <Button type="submit" disabled={busy}>
              Valider la passation
            </Button>
          </div>
        </form>
      )}
    </Modal>
  );
}
