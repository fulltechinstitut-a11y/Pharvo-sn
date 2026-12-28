import {
  CASH_DRAWER_STATUS_LABELS,
  CASH_DRAWER_STATUSES,
  PAYMENT_METHOD_LABELS,
  PAYMENT_METHODS,
  type CashDrawerStatus,
  type PaymentMethod,
} from '@pharvo/domain';
import { useState } from 'react';
import { get, post } from '../api';
import { useSession } from '../session';
import { AnomaliesSection } from './Anomalies';
import { MyCash } from './MyCash';
import { CashMovementSettingsCard, CashMovementsSection } from './CashMovements';
import { RecentHandovers } from './Handovers';
import { PaymentCorrectionSettingsCard, PaymentCorrectionsSection } from './PaymentCorrections';
import { ShiftsSetting } from './Shifts';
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
  PageHeader,
  useAction,
  useResource,
} from '../ui';

interface CashSession {
  id: string;
  drawerName: string;
  userName: string;
  deviceName: string;
  status: 'open' | 'closed';
  openedAt: string;
  openingFloatXof: number;
  closedAt: string | null;
  closingCountedXof: number | null;
  closingExpectedXof: number | null;
  closingGapXof: number | null;
  closingNote: string | null;
  totals: {
    saleCount: number;
    salesTotalXof: number;
    byMethod: Record<PaymentMethod, number>;
    repayments?: { count: number; totalXof: number };
    movements?: { count: number; inXof: number; outXof: number; depositsXof: number };
    /** Ventes hors-ligne encaissées ici mais non enregistrées (ADR-0024). */
    offlineUnrecorded?: { count: number; totalXof: number; cashXof: number };
    expectedCashXof: number;
  };
}

interface Drawer {
  id: string;
  name: string;
  status: CashDrawerStatus;
  openSession: { userName: string; deviceName: string; openedAt: string } | null;
}

const DRAWER_TONE = { available: 'green', maintenance: 'amber', blocked: 'red' } as const;

function gapBadge(gap: number | null) {
  if (gap === null) return null;
  if (gap === 0) return <Badge tone="green">Aucun écart</Badge>;
  return (
    <Badge tone="red">
      Écart {gap > 0 ? '+' : '−'} {formatXof(Math.abs(gap))}
    </Badge>
  );
}

/** Caisses et sessions de caisse (S7, ADR-0011). */
export function CashScreen() {
  const { can } = useSession();
  const canView = can('cash_session', 'view');
  const canConfigure = can('settings', 'configure');
  const canSeeMovements =
    canView || can('cash_movement', 'view') || can('cash_movement', 'validate');
  const canSeeCorrections =
    canView || can('payment_correction', 'view') || can('payment_correction', 'validate');
  const open = useResource(
    () => (canView ? get<CashSession[]>('/cash/sessions?status=open') : Promise.resolve([])),
    [canView],
  );
  const closed = useResource(
    () =>
      canView ? get<CashSession[]>('/cash/sessions?status=closed&limit=20') : Promise.resolve([]),
    [canView],
  );
  const canOpen = can('cash_session', 'create');
  const canSeeGaps = canView || canOpen || can('cash_session', 'validate');
  const canListDrawers = canView || canOpen || canConfigure;
  const drawers = useResource(
    () => (canListDrawers ? get<Drawer[]>('/cash/drawers') : Promise.resolve([])),
    [canListDrawers],
  );
  // Change après chaque action de caisse : recharge les écarts, passations et mouvements.
  const [version, setVersion] = useState(0);
  const reloadAll = () => {
    open.reload();
    closed.reload();
    drawers.reload();
    setVersion((v) => v + 1);
  };

  return (
    <>
      <PageHeader
        title="Caisses et sessions"
        subtitle="Ouvrez et fermez votre caisse, suivez celles de l’équipe et réglez les écarts, au même endroit."
        actions={
          <Button variant="secondary" onClick={reloadAll}>
            Actualiser
          </Button>
        }
      />

      {canOpen && <MyCash onChanged={reloadAll} />}

      {canView && (
        <section className="mb-8">
          <h2 className="mb-3 font-semibold">Sessions ouvertes</h2>
          <ErrorBox error={open.error} />
          {open.data?.length === 0 && (
            <Card className="p-6 text-center text-sm text-slate-500">
              Aucune caisse ouverte en ce moment.
            </Card>
          )}
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {open.data?.map((s) => (
              <Card key={s.id} className="space-y-3 p-4">
                <div className="flex flex-wrap items-start justify-between gap-x-2 gap-y-1">
                  <div className="min-w-0">
                    <div className="font-semibold break-words">
                      {s.drawerName} · {s.userName}
                    </div>
                    <div className="text-sm text-slate-500">
                      {s.deviceName} · depuis {formatDate(s.openedAt)}
                    </div>
                  </div>
                  <Badge tone="teal">Ouverte</Badge>
                </div>
                <div className="flex items-baseline justify-between gap-2">
                  <span className="text-sm font-medium">Espèces attendues</span>
                  <span className="text-xl font-bold">{formatXof(s.totals.expectedCashXof)}</span>
                </div>
                <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1 text-sm">
                  <dt className="text-slate-500">Fonds initial</dt>
                  <dd className="text-right">{formatXof(s.openingFloatXof)}</dd>
                  {PAYMENT_METHODS.map((m) => (
                    <div key={m} className="contents">
                      <dt className="text-slate-500">{PAYMENT_METHOD_LABELS[m]}</dt>
                      <dd className="text-right">{formatXof(s.totals.byMethod[m] ?? 0)}</dd>
                    </div>
                  ))}
                  <dt className="text-slate-500">
                    {s.totals.saleCount} vente{s.totals.saleCount > 1 ? 's' : ''}
                  </dt>
                  <dd className="text-right font-medium">{formatXof(s.totals.salesTotalXof)}</dd>
                  {s.totals.repayments && s.totals.repayments.count > 0 && (
                    <>
                      <dt className="text-slate-500">Remboursements de crédit</dt>
                      <dd className="text-right font-medium">
                        {formatXof(s.totals.repayments.totalXof)}
                      </dd>
                    </>
                  )}
                  {s.totals.movements && s.totals.movements.count > 0 && (
                    <>
                      <dt className="text-slate-500">Entrées / sorties / dépôts</dt>
                      <dd className="text-right">
                        +{formatXof(s.totals.movements.inXof)} / −
                        {formatXof(s.totals.movements.outXof)} / −
                        {formatXof(s.totals.movements.depositsXof)}
                      </dd>
                    </>
                  )}
                  {s.totals.offlineUnrecorded && s.totals.offlineUnrecorded.count > 0 && (
                    <>
                      <dt className="text-amber-800">Hors-ligne non enregistré</dt>
                      <dd className="text-right font-medium text-amber-800">
                        {formatXof(s.totals.offlineUnrecorded.totalXof)} (espèces{' '}
                        {formatXof(s.totals.offlineUnrecorded.cashXof)})
                      </dd>
                    </>
                  )}
                </dl>
              </Card>
            ))}
          </div>
        </section>
      )}

      {canSeeGaps && <AnomaliesSection key={`a${version}`} />}

      {canView && (
        <section className="mb-8">
          <h2 className="mb-3 font-semibold">Dernières sessions fermées</h2>
          <ErrorBox error={closed.error} />
          {closed.data?.length === 0 && (
            <Card className="p-6 text-center text-sm text-slate-500">
              Aucune session fermée pour l’instant.
            </Card>
          )}
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {closed.data?.map((s) => (
              <Card key={s.id} className="space-y-2 p-4">
                <div className="flex flex-wrap items-start justify-between gap-x-2 gap-y-1">
                  <div className="min-w-0">
                    <div className="font-semibold break-words">
                      {s.drawerName} · {s.userName}
                    </div>
                    <div className="text-sm text-slate-500">
                      {formatDate(s.openedAt)} → {formatDate(s.closedAt)}
                    </div>
                  </div>
                  {gapBadge(s.closingGapXof)}
                </div>
                <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1 text-sm">
                  <dt className="text-slate-500">Espèces attendues</dt>
                  <dd className="text-right">{formatXof(s.closingExpectedXof)}</dd>
                  <dt className="text-slate-500">Espèces comptées</dt>
                  <dd className="text-right">{formatXof(s.closingCountedXof)}</dd>
                  <dt className="text-slate-500">
                    {s.totals.saleCount} vente{s.totals.saleCount > 1 ? 's' : ''}
                  </dt>
                  <dd className="text-right">{formatXof(s.totals.salesTotalXof)}</dd>
                </dl>
                {s.closingNote && (
                  <p className="text-sm break-words text-slate-600">« {s.closingNote} »</p>
                )}
              </Card>
            ))}
          </div>
        </section>
      )}

      {canView && <RecentHandovers key={`h${version}`} />}
      {canSeeMovements && <CashMovementsSection key={`m${version}`} />}
      {canSeeCorrections && <PaymentCorrectionsSection />}

      {canListDrawers && <DrawersSection drawers={drawers} canConfigure={canConfigure} />}
      {canConfigure && <LockSetting />}
      {canConfigure && <ShiftsSetting />}
      {canConfigure && <CashMovementSettingsCard />}
      {canConfigure && <PaymentCorrectionSettingsCard />}
    </>
  );
}

function DrawersSection({
  drawers,
  canConfigure,
}: {
  drawers: { data: Drawer[] | null; error: string | null; reload: () => void };
  canConfigure: boolean;
}) {
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<Drawer | null>(null);
  return (
    <section className="mb-8">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold">Caisses</h2>
        {canConfigure && (
          <Button variant="secondary" onClick={() => setAdding(true)}>
            Ajouter une caisse
          </Button>
        )}
      </div>
      <ErrorBox error={drawers.error} />
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {drawers.data?.map((d) => (
          <Card key={d.id} className="space-y-2 p-4">
            <div className="flex flex-wrap items-start justify-between gap-x-2 gap-y-1">
              <div className="min-w-0 font-semibold break-words">{d.name}</div>
              <Badge tone={DRAWER_TONE[d.status]}>{CASH_DRAWER_STATUS_LABELS[d.status]}</Badge>
            </div>
            <div className="text-sm text-slate-600">
              {d.openSession
                ? `Ouverte par ${d.openSession.userName} (${d.openSession.deviceName})`
                : 'Aucune session ouverte'}
            </div>
            {canConfigure && (
              <Button variant="ghost" className="-ml-2 px-2 py-1" onClick={() => setEditing(d)}>
                Changer l’état
              </Button>
            )}
          </Card>
        ))}
      </div>
      {adding && (
        <AddDrawer
          onClose={() => setAdding(false)}
          onDone={() => {
            setAdding(false);
            drawers.reload();
          }}
        />
      )}
      {editing && (
        <DrawerStatus
          drawer={editing}
          onClose={() => setEditing(null)}
          onDone={() => {
            setEditing(null);
            drawers.reload();
          }}
        />
      )}
    </section>
  );
}

function AddDrawer({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [name, setName] = useState('');
  const { busy, error, run } = useAction();
  return (
    <Modal title="Ajouter une caisse" onClose={onClose}>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          void run(async () => {
            await post('/cash/drawers', { name });
            onDone();
          });
        }}
      >
        <Field label="Nom" hint="Ex. Caisse 2, Comptoir garde de nuit.">
          <input
            className={inputClass}
            value={name}
            maxLength={40}
            onChange={(e) => setName(e.target.value)}
          />
        </Field>
        <ErrorBox error={error} />
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            Annuler
          </Button>
          <Button type="submit" disabled={busy || !name.trim()}>
            Ajouter
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function DrawerStatus({
  drawer,
  onClose,
  onDone,
}: {
  drawer: Drawer;
  onClose: () => void;
  onDone: () => void;
}) {
  const [status, setStatus] = useState<CashDrawerStatus>(drawer.status);
  const [reason, setReason] = useState('');
  const { busy, error, run } = useAction();
  return (
    <Modal title={`État de ${drawer.name}`} onClose={onClose}>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          void run(async () => {
            await post(`/cash/drawers/${drawer.id}/status`, { status, reason });
            onDone();
          });
        }}
      >
        <Field label="État">
          <select
            className={inputClass}
            value={status}
            onChange={(e) => setStatus(e.target.value as CashDrawerStatus)}
          >
            {CASH_DRAWER_STATUSES.map((s) => (
              <option key={s} value={s}>
                {CASH_DRAWER_STATUS_LABELS[s]}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Motif (obligatoire)" hint="Conservé dans le journal avec votre nom.">
          <textarea
            className={inputClass}
            rows={2}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
        </Field>
        <ErrorBox error={error} />
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            Annuler
          </Button>
          <Button type="submit" disabled={busy || status === drawer.status}>
            Enregistrer
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function LockSetting() {
  const current = useResource(() => get<{ lockMinutes: number }>('/cash/settings'));
  const [value, setValue] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const { busy, error, run } = useAction();
  const shown = value ?? (current.data ? String(current.data.lockMinutes) : '');
  return (
    <section className="mb-8">
      <h2 className="mb-3 font-semibold">Verrouillage des postes de caisse</h2>
      <Card className="max-w-lg space-y-3 p-4">
        <p className="text-sm text-slate-600">
          Sans activité pendant ce délai, le poste se verrouille et demande le code PIN. La caisse
          reste ouverte pendant le verrouillage.
        </p>
        <form
          className="flex flex-wrap items-end gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            setSaved(false);
            void run(async () => {
              await post('/cash/settings', { lockMinutes: Number(shown) });
              setSaved(true);
              setValue(null);
              current.reload();
            });
          }}
        >
          <Field label="Délai (minutes, de 1 à 60)">
            <input
              className={`${inputClass} w-28`}
              inputMode="numeric"
              value={shown}
              onChange={(e) => {
                setValue(e.target.value);
                setSaved(false);
              }}
            />
          </Field>
          <Button type="submit" disabled={busy || !shown}>
            Enregistrer
          </Button>
        </form>
        <ErrorBox error={error ?? current.error} />
        {saved && (
          <Notice>
            Enregistré. Les postes appliquent le nouveau délai à la prochaine connexion.
          </Notice>
        )}
      </Card>
    </section>
  );
}
