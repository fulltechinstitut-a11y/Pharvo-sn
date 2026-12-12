import {
  OFFLINE_DECISION_LABELS,
  PAYMENT_METHOD_LABELS,
  type OfflineIssueView,
} from '@pharvo/domain';
import { useState } from 'react';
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
  PageHeader,
  useAction,
  useResource,
} from '../ui';

interface OpenSession {
  id: string;
  drawerName: string;
  userName: string;
  deviceName: string;
}
interface IssueList {
  issues: OfflineIssueView[];
  openSessions: OpenSession[];
}

type Filter = 'pending' | 'all';

/**
 * Ventes faites sans Internet qui n'ont pas pu être enregistrées (S10, ADR-0024) : dernier
 * article vendu ailleurs (conflit), compte désactivé, caisse fermée… Une personne habilitée, qui
 * n'a pas fait la vente, l'enregistre au nom du caissier ou la rejette avec un motif.
 */
export function OfflineSalesScreen() {
  const { me, can } = useSession();
  const [filter, setFilter] = useState<Filter>('pending');
  const [deciding, setDeciding] = useState<{
    issue: OfflineIssueView;
    decision: 'record' | 'reject';
  } | null>(null);
  const list = useResource(() => get<IssueList>(`/offline-sales?status=${filter}`), [filter]);
  const mayDecide = me.isOwner || can('offline_sales', 'validate');

  return (
    <>
      <PageHeader
        title="Ventes hors-ligne"
        subtitle="Ventes faites sans Internet que le serveur n’a pas pu enregistrer. Rien n’est corrigé automatiquement : une personne habilitée, qui n’a pas fait la vente, l’enregistre au nom du caissier ou la rejette avec un motif. En attendant, l’argent encaissé apparaît comme « hors-ligne non enregistré » dans la caisse."
        actions={
          <Button variant="secondary" onClick={() => list.reload()}>
            Actualiser
          </Button>
        }
      />
      <div role="tablist" aria-label="Filtre" className="mb-4 flex flex-wrap gap-2">
        {(
          [
            ['pending', 'À résoudre'],
            ['all', 'Toutes'],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={filter === key}
            onClick={() => setFilter(key)}
            className={`rounded-full px-3 py-1 text-sm ring-1 ${
              filter === key
                ? 'bg-pharvo-700 text-white ring-pharvo-700'
                : 'bg-white text-slate-700 ring-slate-300 hover:bg-slate-50'
            }`}
          >
            {label}
          </button>
        ))}
      </div>
      <ErrorBox error={list.error} />
      {list.data?.issues.length === 0 && (
        <Card className="p-6 text-center text-sm text-slate-500">
          {filter === 'pending'
            ? 'Aucune vente hors-ligne à résoudre.'
            : 'Aucune vente hors-ligne.'}
        </Card>
      )}
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        {list.data?.issues.map((x) => {
          const own = x.userId === me.id;
          const open = !x.decision;
          const short = x.lines.some((l) => l.shortage > 0);
          return (
            <Card key={x.id} className="space-y-3 p-4">
              <div className="flex flex-wrap items-start justify-between gap-x-2 gap-y-1">
                <div className="min-w-0">
                  <div className="font-semibold break-words">
                    {formatXof(x.totalXof)} · {x.userName}
                  </div>
                  <div className="text-sm text-slate-500">
                    Vendue le {formatDate(x.clientCreatedAt)} sur {x.deviceName}
                  </div>
                </div>
                <span className="shrink-0">
                  {x.decision ? (
                    <Badge tone={x.decision.decision === 'recorded' ? 'green' : 'slate'}>
                      {OFFLINE_DECISION_LABELS[x.decision.decision]}
                    </Badge>
                  ) : (
                    <Badge tone={x.status === 'conflict' ? 'red' : 'amber'}>
                      {x.status === 'conflict' ? 'Conflit de stock' : 'Rejetée par le serveur'}
                    </Badge>
                  )}
                </span>
              </div>
              <p className="text-sm break-words">
                <span className="text-slate-500">Raison :</span> {x.message}
              </p>
              <ul className="space-y-1 text-sm">
                {x.lines.map((l) => (
                  <li key={l.productId} className="flex justify-between gap-3">
                    <span className="min-w-0 break-words">
                      {l.quantity} × {l.productName}
                      {l.prescriptionRequired ? ' (ordonnance)' : ''}
                      {open && l.shortage > 0 && (
                        <span className="text-red-700">
                          {' '}
                          — manque {l.shortage} (stock vendable : {l.usableNow})
                        </span>
                      )}
                    </span>
                    <span className="shrink-0">{formatXof(l.quantity * l.unitPriceXof)}</span>
                  </li>
                ))}
                <li className="border-t border-slate-100 pt-1 text-slate-600">
                  Encaissé :{' '}
                  {x.payments
                    .map((p) => `${PAYMENT_METHOD_LABELS[p.method]} ${formatXof(p.amountXof)}`)
                    .join(' · ')}
                  {x.hasDiscount ? ' (avec remise)' : ''}
                </li>
              </ul>
              <p className="text-sm text-slate-600">
                Caisse d’origine :{' '}
                {x.origin
                  ? `${x.origin.drawerName}${x.origin.open ? ' (ouverte)' : ' (fermée)'}`
                  : 'introuvable'}
              </p>
              {x.decision && (
                <p className="text-sm break-words text-slate-600">
                  {OFFLINE_DECISION_LABELS[x.decision.decision]} par {x.decision.decidedByName} ·{' '}
                  {formatDate(x.decision.decidedAt)}
                  {x.decision.saleNo ? ` · ticket n° ${x.decision.saleNo}` : ''}
                  {x.decision.adjusted ? ' · stock régularisé' : ''}
                  {x.decision.reason ? ` — « ${x.decision.reason} »` : ''}
                </p>
              )}
              {open && own && (
                <p className="text-xs text-slate-500">
                  C’est votre vente : une autre personne habilitée doit décider.
                </p>
              )}
              {open && mayDecide && !own && (
                <div className="flex flex-wrap justify-end gap-2">
                  <Button
                    variant="secondary"
                    onClick={() => setDeciding({ issue: x, decision: 'reject' })}
                  >
                    Rejeter
                  </Button>
                  <Button onClick={() => setDeciding({ issue: x, decision: 'record' })}>
                    {short ? 'Régulariser et enregistrer' : 'Enregistrer'}
                  </Button>
                </div>
              )}
            </Card>
          );
        })}
      </div>
      {deciding && list.data && (
        <DecisionModal
          {...deciding}
          openSessions={list.data.openSessions}
          onClose={() => setDeciding(null)}
          onDone={() => {
            setDeciding(null);
            list.reload();
          }}
        />
      )}
    </>
  );
}

function DecisionModal({
  issue,
  decision,
  openSessions,
  onClose,
  onDone,
}: {
  issue: OfflineIssueView;
  decision: 'record' | 'reject';
  openSessions: OpenSession[];
  onClose: () => void;
  onDone: () => void;
}) {
  const originOpen = issue.origin?.open ? issue.origin.cashSessionId : null;
  const [sessionId, setSessionId] = useState(originOpen ?? '');
  const [text, setText] = useState('');
  const { busy, error, run } = useAction();
  const record = decision === 'record';
  const shortages = issue.lines.filter((l) => l.shortage > 0);
  return (
    <Modal
      title={record ? 'Enregistrer la vente hors-ligne' : 'Rejeter la vente hors-ligne'}
      onClose={onClose}
    >
      <p className="text-sm text-slate-600">
        Vente de {formatXof(issue.totalXof)} faite par {issue.userName} le{' '}
        {formatDate(issue.clientCreatedAt)}.
        {record
          ? ' Elle sera enregistrée au nom du caissier, à son heure d’origine.'
          : ` L’argent encaissé (${formatXof(issue.totalXof)}, dont ${formatXof(issue.cashXof)} en espèces) restera « hors-ligne non enregistré » dans la caisse d’origine : remboursez le client ou expliquez l’excédent.`}
      </p>
      {record && shortages.length > 0 && (
        <p className="rounded-md bg-amber-50 p-3 text-sm text-amber-900 ring-1 ring-amber-200">
          En confirmant, vous attestez que la marchandise a bien été remise. Une régularisation
          d’entrée tracée couvre le manque :{' '}
          {shortages.map((l) => `${l.shortage} × ${l.productName}`).join(', ')}.
        </p>
      )}
      {record && (
        <Field
          label="Caisse qui reçoit la vente"
          hint={
            originOpen
              ? 'Par défaut, la caisse d’origine, encore ouverte.'
              : 'La caisse d’origine est fermée : choisissez une caisse ouverte et déposez-y l’argent.'
          }
        >
          <select
            className={inputClass}
            value={sessionId}
            onChange={(e) => setSessionId(e.target.value)}
          >
            {!originOpen && <option value="">Choisir…</option>}
            {openSessions.map((s) => (
              <option key={s.id} value={s.id}>
                {s.drawerName} — {s.userName} ({s.deviceName})
                {s.id === originOpen ? ' · caisse d’origine' : ''}
              </option>
            ))}
          </select>
        </Field>
      )}
      <Field label={record ? 'Commentaire (facultatif)' : 'Motif du rejet (obligatoire)'}>
        <textarea
          className={inputClass}
          rows={3}
          maxLength={300}
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
      </Field>
      <ErrorBox error={error} />
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onClose}>
          Annuler
        </Button>
        <Button
          disabled={busy || (record ? !sessionId : text.trim().length < 3)}
          onClick={() =>
            void run(() =>
              record
                ? post(`/offline-sales/${issue.id}/record`, {
                    cashSessionId: sessionId === originOpen ? null : sessionId,
                    note: text.trim() || null,
                  })
                : post(`/offline-sales/${issue.id}/reject`, { reason: text.trim() }),
            ).then((ok) => ok && onDone())
          }
        >
          {record ? (shortages.length ? 'Régulariser et enregistrer' : 'Enregistrer') : 'Rejeter'}
        </Button>
      </div>
    </Modal>
  );
}
