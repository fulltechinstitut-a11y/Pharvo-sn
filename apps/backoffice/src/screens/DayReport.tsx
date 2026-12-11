import {
  ELECTRONIC_METHODS,
  PAYMENT_METHOD_LABELS,
  PAYMENT_METHODS,
  SETTLEMENT_METHODS,
  dakarToday,
  type ElectronicAmounts,
  type PaymentMethod,
  type SettlementMethod,
} from '@pharvo/domain';
import { useState } from 'react';
import { get } from '../api';
import {
  Badge,
  Button,
  Card,
  ErrorBox,
  formatDate,
  formatXof,
  PageHeader,
  useResource,
} from '../ui';
import { HandoverCard, signedXof, type Handover } from './Handovers';

interface ReportSession {
  id: string;
  drawerName: string;
  userName: string;
  status: 'open' | 'closed';
  openedAt: string;
  closedAt: string | null;
  openingFloatXof: number;
  closingCountedXof: number | null;
  closingGapXof: number | null;
  endedBy: 'close' | 'handover' | null;
  closingElectronic?: { declared: ElectronicAmounts; gaps: ElectronicAmounts } | null;
  totals: { saleCount: number; salesTotalXof: number; expectedCashXof: number };
}

interface DayReport {
  day: string;
  generatedAt: string;
  sales: { count: number; totalXof: number; byMethod: Record<PaymentMethod, number> };
  repayments: { count: number; totalXof: number; byMethod: Record<SettlementMethod, number> };
  sessions: ReportSession[];
  handovers: Handover[];
  gaps: { count: number; totalXof: number; shortXof: number; overXof: number };
  openNow: { count: number; expectedCashXof: number };
  openAnomalies: { count: number; gapXof: number };
}

const ENDED: Record<'close' | 'handover', string> = {
  close: 'Fermée',
  handover: 'Passée',
};

/** Rapport de journée (clôture journalière sans fermer les caisses, S8). */
export function DayReportScreen() {
  const [day, setDay] = useState(dakarToday());
  const report = useResource(() => get<DayReport>(`/cash/day-report?day=${day}`), [day]);
  const r = report.data;
  return (
    <>
      <PageHeader
        title="Journée de caisse"
        subtitle="Le point de la journée, sans fermer les caisses : ventes par moyen de paiement, remboursements de crédit, sessions, passations et écarts."
        actions={
          <>
            <input
              type="date"
              aria-label="Jour"
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
              value={day}
              max={dakarToday()}
              onChange={(e) => e.target.value && setDay(e.target.value)}
            />
            <Button variant="secondary" onClick={report.reload}>
              Actualiser
            </Button>
            <Button variant="secondary" onClick={() => window.print()}>
              Imprimer
            </Button>
          </>
        }
      />
      <ErrorBox error={report.error} />
      {r && (
        <div className="space-y-8">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Card className="p-4">
              <div className="text-sm text-slate-500">Ventes</div>
              <div className="mt-1 text-2xl font-bold" aria-label="Total des ventes">
                {formatXof(r.sales.totalXof)}
              </div>
              <div className="text-sm text-slate-500">{r.sales.count} ticket(s)</div>
            </Card>
            <Card className="p-4">
              <div className="text-sm text-slate-500">Remboursements de crédit</div>
              <div className="mt-1 text-2xl font-bold">{formatXof(r.repayments.totalXof)}</div>
              <div className="text-sm text-slate-500">{r.repayments.count} remboursement(s)</div>
            </Card>
            <Card className="p-4">
              <div className="text-sm text-slate-500">Écarts de caisse</div>
              <div
                className={`mt-1 text-2xl font-bold ${r.gaps.count ? 'text-red-700' : ''}`}
                aria-label="Écarts de caisse"
              >
                {r.gaps.count ? signedXof(r.gaps.totalXof) : 'Aucun'}
              </div>
              <div className="text-sm text-slate-500">
                {r.gaps.count
                  ? `Manquant ${formatXof(r.gaps.shortXof)} · en trop ${formatXof(r.gaps.overXof)}`
                  : 'Sur les sessions terminées ce jour'}
              </div>
            </Card>
            <Card className="p-4">
              <div className="text-sm text-slate-500">Caisses ouvertes maintenant</div>
              <div className="mt-1 text-2xl font-bold">{r.openNow.count}</div>
              <div className="text-sm text-slate-500">
                Espèces attendues {formatXof(r.openNow.expectedCashXof)}
              </div>
            </Card>
          </div>
          {r.openAnomalies.count > 0 && (
            <p className="text-sm text-amber-900" role="status">
              {r.openAnomalies.count} écart(s) de caisse à traiter, toutes dates confondues (
              {signedXof(r.openAnomalies.gapXof)}) : voir « Écarts de caisse ».
            </p>
          )}

          <section>
            <h2 className="mb-3 font-semibold">Encaissements par moyen de paiement</h2>
            <Card className="max-w-lg p-4">
              <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1 text-sm">
                {PAYMENT_METHODS.map((m) => (
                  <div key={m} className="contents">
                    <dt className="text-slate-500">Ventes — {PAYMENT_METHOD_LABELS[m]}</dt>
                    <dd className="text-right">{formatXof(r.sales.byMethod[m] ?? 0)}</dd>
                  </div>
                ))}
                {SETTLEMENT_METHODS.filter((m) => r.repayments.byMethod[m]).map((m) => (
                  <div key={m} className="contents">
                    <dt className="text-slate-500">Remboursements — {PAYMENT_METHOD_LABELS[m]}</dt>
                    <dd className="text-right">{formatXof(r.repayments.byMethod[m])}</dd>
                  </div>
                ))}
              </dl>
            </Card>
          </section>

          <section>
            <h2 className="mb-3 font-semibold">Sessions de caisse de la journée</h2>
            {r.sessions.length === 0 && (
              <Card className="p-6 text-center text-sm text-slate-500">
                Aucune session ce jour-là.
              </Card>
            )}
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
              {r.sessions.map((s) => (
                <Card key={s.id} className="space-y-2 p-4">
                  <div className="flex flex-wrap items-start justify-between gap-x-2 gap-y-1">
                    <div className="min-w-0">
                      <div className="font-semibold break-words">
                        {s.drawerName} · {s.userName}
                      </div>
                      <div className="text-sm text-slate-500">
                        {formatDate(s.openedAt)}
                        {s.closedAt ? ` → ${formatDate(s.closedAt)}` : ''}
                      </div>
                    </div>
                    <span className="shrink-0">
                      {s.endedBy ? (
                        <Badge tone="slate">{ENDED[s.endedBy]}</Badge>
                      ) : (
                        <Badge tone="teal">Ouverte</Badge>
                      )}
                    </span>
                  </div>
                  <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1 text-sm">
                    <dt className="text-slate-500">Fonds initial</dt>
                    <dd className="text-right">{formatXof(s.openingFloatXof)}</dd>
                    <dt className="text-slate-500">{s.totals.saleCount} vente(s)</dt>
                    <dd className="text-right">{formatXof(s.totals.salesTotalXof)}</dd>
                    <dt className="text-slate-500">Espèces attendues</dt>
                    <dd className="text-right">{formatXof(s.totals.expectedCashXof)}</dd>
                    {s.closingCountedXof !== null && (
                      <>
                        <dt className="text-slate-500">Compté</dt>
                        <dd className="text-right">{formatXof(s.closingCountedXof)}</dd>
                        <dt className="text-slate-500">Écart</dt>
                        <dd
                          className={`text-right font-medium ${s.closingGapXof ? 'text-red-700' : 'text-emerald-700'}`}
                        >
                          {signedXof(s.closingGapXof ?? 0)}
                        </dd>
                      </>
                    )}
                    {s.closingElectronic &&
                      ELECTRONIC_METHODS.filter(
                        (m) => s.closingElectronic!.declared[m] || s.closingElectronic!.gaps[m],
                      ).map((m) => (
                        <div key={m} className="contents">
                          <dt className="text-slate-500">{PAYMENT_METHOD_LABELS[m]} déclaré</dt>
                          <dd className="text-right">
                            {formatXof(s.closingElectronic!.declared[m])}
                            {s.closingElectronic!.gaps[m] !== 0 && (
                              <span className="ml-1 font-medium text-red-700">
                                ({signedXof(s.closingElectronic!.gaps[m])})
                              </span>
                            )}
                          </dd>
                        </div>
                      ))}
                  </dl>
                </Card>
              ))}
            </div>
          </section>

          <section>
            <h2 className="mb-3 font-semibold">Passations de la journée</h2>
            {r.handovers.length === 0 && (
              <Card className="p-6 text-center text-sm text-slate-500">
                Aucune passation ce jour-là.
              </Card>
            )}
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              {r.handovers.map((h) => (
                <HandoverCard key={h.id} h={h} />
              ))}
            </div>
          </section>
          <p className="text-xs text-slate-500">Rapport établi le {formatDate(r.generatedAt)}.</p>
        </div>
      )}
    </>
  );
}
