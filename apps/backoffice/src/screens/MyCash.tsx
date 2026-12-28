import {
  ELECTRONIC_METHODS,
  PAYMENT_METHOD_LABELS,
  type CashDrawerStatus,
  type ElectronicAmounts,
} from '@pharvo/domain';
import { useState, type FormEvent } from 'react';
import { get, post } from '../api';
import { useSession } from '../session';
import {
  Badge,
  Button,
  Card,
  ErrorBox,
  Field,
  formatDate,
  formatXof,
  inputClass,
  Modal,
  Notice,
  useAction,
  useResource,
} from '../ui';
import {
  AmountField,
  ElectronicFields,
  EMPTY_ELECTRONIC,
  parseElectronic,
  toInt,
} from './cashForm';
import { HandoverDialog } from './HandoverDialog';
import { signedXof } from './Handovers';
import { MovementDialog } from './MovementDialog';

/** Adresse de l'application de caisse ; VITE_POS_URL la remplace (ex. nouveau nom de domaine). */
const POS_URL: string = import.meta.env.VITE_POS_URL ?? 'https://pharvo-caisse.vercel.app';

interface MySession {
  id: string;
  drawerName: string;
  deviceName: string;
  openedAt: string;
  closingCountedXof: number | null;
  closingExpectedXof: number | null;
  closingGapXof: number | null;
  closingElectronic?: { gaps: ElectronicAmounts } | null;
  totals: { expectedCashXof: number };
}

interface FreeDrawer {
  id: string;
  name: string;
  status: CashDrawerStatus;
  openSession: { userName: string } | null;
}

function PosLink({ children }: { children: string }) {
  return (
    <a
      href={POS_URL}
      target="_blank"
      rel="noreferrer"
      className="inline-flex items-center justify-center rounded-md bg-white px-3 py-1.5 text-sm font-medium text-slate-700 ring-1 ring-slate-300 transition-colors hover:bg-slate-50"
    >
      {children}
    </a>
  );
}

/** Sa propre caisse depuis le back-office : ouvrir, entrée ou sortie, passer, fermer (ADR-0034). */
export function MyCash({ onChanged }: { onChanged: () => void }) {
  // Enveloppé : « aucune session » ne se confond pas avec « pas encore chargé ».
  const mine = useResource(async () => ({
    session: (await get<MySession | null | undefined>('/cash/sessions/current')) ?? null,
  }));
  const { can } = useSession();
  const [dialog, setDialog] = useState<'open' | 'close' | 'movement' | null>(null);
  // Gardé à part : la passation affiche son résultat alors que la session est déjà close.
  const [passing, setPassing] = useState<string | null>(null);
  const [closed, setClosed] = useState<MySession | null>(null);
  const session = mine.data?.session ?? null;
  const done = () => {
    setDialog(null);
    mine.reload();
    onChanged();
  };

  return (
    <section className="mb-8">
      <h2 className="mb-3 font-semibold">Ma caisse</h2>
      <ErrorBox error={mine.error} />
      {mine.data && (
        <Card className="flex flex-wrap items-center justify-between gap-4 p-4">
          {session ? (
            <div className="min-w-0 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-base font-semibold">{session.drawerName}</span>
                <Badge tone="teal">Ouverte</Badge>
              </div>
              <p className="mt-1 text-slate-600">
                Depuis {formatDate(session.openedAt)}, sur l’appareil « {session.deviceName} ».
              </p>
            </div>
          ) : (
            <div className="min-w-0 max-w-2xl text-sm text-slate-700">
              <p className="font-medium">Vous n’avez pas de caisse ouverte.</p>
              <ol className="mt-1 list-decimal space-y-0.5 pl-5">
                <li>Ouvrez votre caisse et indiquez l’argent déjà dans le tiroir.</li>
                <li>Vendez dans l’application de caisse.</li>
                <li>Revenez ici pour fermer votre caisse : l’écart est calculé tout seul.</li>
              </ol>
            </div>
          )}
          <div className="flex flex-wrap gap-2">
            <a
              href="#register"
              className="inline-flex items-center justify-center rounded-md bg-white px-3 py-1.5 text-sm font-medium text-slate-700 ring-1 ring-slate-300 transition-colors hover:bg-slate-50"
            >
              Registre des ventes
            </a>
            {session && (
              <>
                <PosLink>Vendre</PosLink>
                {can('cash_movement', 'create') && (
                  <Button variant="secondary" onClick={() => setDialog('movement')}>
                    Entrée / sortie
                  </Button>
                )}
                {can('handover', 'create') && (
                  <Button variant="secondary" onClick={() => setPassing(session.drawerName)}>
                    Passer la caisse
                  </Button>
                )}
              </>
            )}
            <Button onClick={() => setDialog(session ? 'close' : 'open')}>
              {session ? 'Fermer ma caisse' : 'Ouvrir ma caisse'}
            </Button>
          </div>
        </Card>
      )}
      {dialog === 'open' && <OpenDialog onClose={() => setDialog(null)} onDone={done} />}
      {dialog === 'close' && session && (
        <CloseDialog
          session={session}
          onClose={() => setDialog(null)}
          onDone={(s) => {
            setClosed(s);
            done();
          }}
        />
      )}
      {dialog === 'movement' && session && (
        <MovementDialog
          drawerName={session.drawerName}
          availableXof={session.totals.expectedCashXof}
          onClose={() => setDialog(null)}
          onDone={done}
        />
      )}
      {passing && (
        <HandoverDialog drawerName={passing} onClose={() => setPassing(null)} onDone={done} />
      )}
      {closed && <ClosedDialog session={closed} onClose={() => setClosed(null)} />}
    </section>
  );
}

function OpenDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const drawers = useResource(() => get<FreeDrawer[]>('/cash/drawers'));
  const devices = useResource(() => get<{ id: string; name: string }[]>('/cash/devices'));
  const [drawerChoice, setDrawer] = useState('');
  const [deviceChoice, setDevice] = useState('');
  const [float, setFloat] = useState('');
  // Même identifiant à chaque nouvel essai : un renvoi n'ouvre pas deux sessions.
  const [clientSessionId] = useState(() => crypto.randomUUID());
  const { busy, error, setError, run } = useAction();
  const free = (drawers.data ?? []).filter((d) => d.status === 'available' && !d.openSession);
  const drawerId = drawerChoice || (free.length === 1 ? free[0]!.id : '');
  const deviceId = deviceChoice || (devices.data?.length === 1 ? devices.data[0]!.id : '');

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const floatXof = toInt(float);
    if (!drawerId) return setError('Choisissez une caisse');
    if (!deviceId) return setError('Choisissez l’appareil où vous allez vendre');
    if (floatXof === null) return setError('Indiquez l’argent dans le tiroir (0 s’il est vide)');
    void run(() =>
      post('/cash/sessions', { clientSessionId, drawerId, deviceId, floatXof, count: null }),
    ).then((ok) => ok && onDone());
  };

  const noDevice = devices.data?.length === 0;
  const noDrawer = drawers.data !== null && free.length === 0;
  return (
    <Modal title="Ouvrir ma caisse" onClose={onClose}>
      <ErrorBox error={drawers.error ?? devices.error} />
      {noDevice ? (
        <div className="space-y-3">
          <Notice>
            Aucun appareil de caisse n’est encore ajouté. Ouvrez l’application de caisse sur
            l’appareil où vous vendez, et connectez-vous une première fois.
          </Notice>
          <PosLink>Ouvrir l’application de caisse</PosLink>
        </div>
      ) : noDrawer ? (
        <Notice>Aucune caisse n’est libre. Fermez-en une, ou ajoutez une caisse plus bas.</Notice>
      ) : (
        <form className="space-y-4" onSubmit={submit}>
          <Field label="Caisse">
            <select
              className={inputClass}
              value={drawerId}
              onChange={(e) => setDrawer(e.target.value)}
            >
              <option value="">Choisir…</option>
              {free.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Appareil où vous allez vendre">
            <select
              className={inputClass}
              value={deviceId}
              onChange={(e) => setDevice(e.target.value)}
            >
              <option value="">Choisir…</option>
              {devices.data?.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </select>
          </Field>
          <AmountField
            label="Argent déjà dans le tiroir (F CFA)"
            hint="0 si le tiroir est vide."
            value={float}
            onChange={setFloat}
          />
          <ErrorBox error={error} />
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={onClose}>
              Annuler
            </Button>
            <Button type="submit" disabled={busy || !drawers.data || !devices.data}>
              Ouvrir la caisse
            </Button>
          </div>
        </form>
      )}
    </Modal>
  );
}

function CloseDialog({
  session,
  onClose,
  onDone,
}: {
  session: MySession;
  onClose: () => void;
  onDone: (s: MySession) => void;
}) {
  const [counted, setCounted] = useState('');
  const [electronic, setElectronic] = useState(EMPTY_ELECTRONIC);
  const [note, setNote] = useState('');
  const { busy, error, setError, run } = useAction();

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const countedXof = toInt(counted);
    if (countedXof === null) return setError('Indiquez l’argent compté (0 si le tiroir est vide)');
    const declared = parseElectronic(electronic);
    if (!declared) return setError('Montant électronique invalide');
    void run(async () =>
      onDone(
        await post<MySession>('/cash/sessions/current/close', {
          countedXof,
          count: null,
          note: note.trim() || null,
          electronic: declared,
        }),
      ),
    );
  };

  return (
    <Modal title={`Fermer ${session.drawerName}`} onClose={onClose}>
      <form className="space-y-4" onSubmit={submit}>
        <p className="text-sm text-slate-600">
          Comptez l’argent du tiroir et recopiez vos relevés. L’écart éventuel est enregistré à
          votre nom.
        </p>
        <AmountField
          label="Argent compté dans le tiroir (F CFA)"
          value={counted}
          onChange={setCounted}
        />
        <ElectronicFields value={electronic} onChange={setElectronic} />
        <Field label="Commentaire (facultatif)">
          <input
            className={inputClass}
            maxLength={300}
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
        </Field>
        <p className="text-xs text-slate-500">
          Des ventes faites sans Internet attendent encore sur l’appareil « {session.deviceName} » ?
          Reconnectez-le avant de fermer.
        </p>
        <ErrorBox error={error} />
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            Annuler
          </Button>
          <Button type="submit" disabled={busy}>
            Fermer la caisse
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function ClosedDialog({ session, onClose }: { session: MySession; onClose: () => void }) {
  const gap = session.closingGapXof ?? 0;
  const gaps = ELECTRONIC_METHODS.filter((m) => (session.closingElectronic?.gaps[m] ?? 0) !== 0);
  const none = gap === 0 && gaps.length === 0;
  return (
    <Modal title={`${session.drawerName} fermée`} onClose={onClose}>
      <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1 text-sm">
        <dt className="text-slate-500">Espèces attendues</dt>
        <dd className="text-right">{formatXof(session.closingExpectedXof)}</dd>
        <dt className="text-slate-500">Espèces comptées</dt>
        <dd className="text-right">{formatXof(session.closingCountedXof)}</dd>
        <dt className="font-medium">Écart</dt>
        <dd className={`text-right font-bold ${gap ? 'text-red-700' : 'text-emerald-700'}`}>
          {gap ? signedXof(gap) : 'Aucun'}
        </dd>
        {gaps.map((m) => (
          <div key={m} className="contents">
            <dt className="font-medium">Écart {PAYMENT_METHOD_LABELS[m]}</dt>
            <dd className="text-right font-bold text-red-700">
              {signedXof(session.closingElectronic!.gaps[m])}
            </dd>
          </div>
        ))}
      </dl>
      {!none && (
        <p className="text-sm text-slate-600">
          Cet écart est à régler sur cette page, dans « Écarts de caisse ».
        </p>
      )}
      <div className="flex justify-end">
        <Button onClick={onClose}>Terminer</Button>
      </div>
    </Modal>
  );
}
