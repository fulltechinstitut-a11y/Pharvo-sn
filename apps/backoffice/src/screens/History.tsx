import {
  MODULE_LABELS,
  ACTION_LABELS,
  type PermissionAction,
  type PermissionModule,
} from '@pharvo/domain';
import { useState } from 'react';
import { get } from '../api';
import { useSession } from '../session';
import type { AccessLogRow, JournalOperation, User } from '../types';
import { Badge, Card, ErrorBox, formatDate, PageHeader, Table, useResource } from '../ui';

const OP_LABELS: Record<string, string> = {
  'user.created': 'Compte créé',
  'user.suspended': 'Compte suspendu',
  'user.reactivated': 'Compte réactivé',
  'user.disabled': 'Compte désactivé',
  'user.pin_set': 'PIN défini',
  'user.mfa_enabled': 'Double authentification activée',
  'device.registered': 'Poste enregistré',
  'device.revoked': 'Poste retiré',
  'group.created': 'Groupe créé',
  'group.updated': 'Groupe modifié',
  'group.archived': 'Groupe archivé',
  'membership.added': 'Membre affecté',
  'membership.ended': 'Affectation clôturée',
  'role.created': 'Rôle créé',
  'role.updated': 'Rôle modifié',
  'role.archived': 'Rôle archivé',
  'user_role.granted': 'Rôle attribué',
  'user_role.revoked': 'Rôle retiré',
};

const EVENT_LABELS: Record<string, string> = {
  'login.success': 'Connexion',
  'login.failure': 'Échec de connexion',
  'login.device_refused': 'Poste refusé',
  'mfa.setup': 'Préparation MFA',
  'password.changed': 'Mot de passe changé',
  'password.change_failure': 'Échec de changement de mot de passe',
  'session.revoked': 'Session révoquée',
  'device.revoked': 'Poste retiré',
  'user.suspend': 'Compte suspendu',
  'user.reactivate': 'Compte réactivé',
  'user.disable': 'Compte désactivé',
  logout: 'Déconnexion',
  'mfa.success': 'Code MFA accepté',
  'mfa.failure': 'Code MFA refusé',
  'access.denied': 'Action refusée',
};

type Grant = { module: PermissionModule; action: PermissionAction };
const grantKey = (g: Grant) => `${g.module}:${g.action}`;
const grantLabel = (g: Grant) =>
  `${MODULE_LABELS[g.module] ?? g.module} : ${ACTION_LABELS[g.action] ?? g.action}`;

/** Différence avant / après des permissions d'un rôle (B-06). */
function PermissionDiff({ payload }: { payload: Record<string, unknown> }) {
  const before = ((payload.before as { permissions?: Grant[] })?.permissions ?? []) as Grant[];
  const after = ((payload.after as { permissions?: Grant[] })?.permissions ?? []) as Grant[];
  const b = new Set(before.map(grantKey));
  const a = new Set(after.map(grantKey));
  const added = after.filter((g) => !b.has(grantKey(g)));
  const removed = before.filter((g) => !a.has(grantKey(g)));
  const kept = after.filter(
    (g) =>
      b.has(grantKey(g)) &&
      JSON.stringify(g) !== JSON.stringify(before.find((x) => grantKey(x) === grantKey(g))),
  );
  if (!added.length && !removed.length && !kept.length)
    return <span className="text-slate-400">Nom ou description</span>;
  return (
    <ul className="space-y-0.5 text-xs">
      {added.map((g) => (
        <li key={`+${grantKey(g)}`} className="text-emerald-700">
          + {grantLabel(g)}
        </li>
      ))}
      {removed.map((g) => (
        <li key={`-${grantKey(g)}`} className="text-red-700">
          − {grantLabel(g)}
        </li>
      ))}
      {kept.map((g) => (
        <li key={`~${grantKey(g)}`} className="text-amber-700">
          ~ {grantLabel(g)} (limites)
        </li>
      ))}
    </ul>
  );
}

export function HistoryScreen() {
  const { can } = useSession();
  const canRights = can('roles_permissions', 'view') || can('audit_log', 'view');
  const canAccess = can('audit_log', 'view');
  const [tab, setTab] = useState<'rights' | 'access'>(canRights ? 'rights' : 'access');
  const users = useResource(() =>
    can('users_groups', 'view') ? get<User[]>('/users') : Promise.resolve([]),
  );
  const names = new Map((users.data ?? []).map((u) => [u.id, u.fullName]));
  const who = (id: string | null) => (id ? (names.get(id) ?? `${id.slice(0, 8)}…`) : '—');

  return (
    <>
      <PageHeader
        title="Historique et journal des accès"
        subtitle="Chaque changement de compte, de groupe, de rôle ou de permission est conservé avec son auteur, sa date et son motif. Rien ne peut être réécrit."
      />
      <div className="mb-4 flex gap-1 border-b border-slate-200">
        {canRights && (
          <TabButton active={tab === 'rights'} onClick={() => setTab('rights')}>
            Changements de droits
          </TabButton>
        )}
        {canAccess && (
          <TabButton active={tab === 'access'} onClick={() => setTab('access')}>
            Connexions et refus
          </TabButton>
        )}
      </div>
      {tab === 'rights' && canRights && <RightsHistory who={who} />}
      {tab === 'access' && canAccess && <AccessLog who={who} />}
    </>
  );
}

function TabButton({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`-mb-px border-b-2 px-4 py-2 text-sm font-medium ${
        active
          ? 'border-pharvo-600 text-pharvo-700'
          : 'border-transparent text-slate-500 hover:text-slate-800'
      }`}
    >
      {children}
    </button>
  );
}

function RightsHistory({ who }: { who: (id: string | null) => string }) {
  const ops = useResource(() => get<JournalOperation[]>('/governance/history?limit=200'));
  return (
    <Card>
      <ErrorBox error={ops.error} />
      <Table head={['Date', 'Opération', 'Par', 'Détail', 'Motif']} empty="Aucun changement.">
        {(ops.data ?? []).map((o) => (
          <tr key={o.id} className="align-top">
            <td className="whitespace-nowrap px-4 py-3 text-xs text-slate-500">
              {formatDate(o.serverTs)}
              <div className="text-slate-400">n° {o.seq}</div>
            </td>
            <td className="px-4 py-3 font-medium">{OP_LABELS[o.type] ?? o.type}</td>
            <td className="px-4 py-3">{who(o.authorId)}</td>
            <td className="px-4 py-3 text-xs text-slate-600">
              {o.type === 'role.updated' ? (
                <PermissionDiff payload={o.payload} />
              ) : (
                <OpDetail op={o} who={who} />
              )}
            </td>
            <td className="px-4 py-3 text-xs text-slate-600">{o.reason ?? '—'}</td>
          </tr>
        ))}
      </Table>
    </Card>
  );
}

function OpDetail({ op, who }: { op: JournalOperation; who: (id: string | null) => string }) {
  const p = op.payload;
  const parts: string[] = [];
  if (typeof p.name === 'string') parts.push(p.name);
  if (typeof p.fullName === 'string') parts.push(p.fullName);
  if (typeof p.userId === 'string' && op.type !== 'user.created') parts.push(who(p.userId));
  if (typeof p.jobFunction === 'string') parts.push(p.jobFunction);
  if (p.isLead === true) parts.push('responsable');
  if (typeof p.newStatus === 'string') parts.push(`→ ${p.newStatus}`);
  return <>{parts.join(' · ') || '—'}</>;
}

function AccessLog({ who }: { who: (id: string | null) => string }) {
  const log = useResource(() => get<AccessLogRow[]>('/access-log?limit=200'));
  return (
    <Card>
      <ErrorBox error={log.error} />
      <Table head={['Date', 'Évènement', 'Utilisateur', 'Détail']} empty="Aucun évènement.">
        {(log.data ?? []).map((e) => {
          const failure = /failure|denied|refused/.test(e.event);
          const d = e.detail;
          return (
            <tr key={e.id}>
              <td className="whitespace-nowrap px-4 py-3 text-xs text-slate-500">
                {formatDate(e.at)}
              </td>
              <td className="px-4 py-3">
                <Badge tone={failure ? 'red' : 'slate'}>{EVENT_LABELS[e.event] ?? e.event}</Badge>
              </td>
              <td className="px-4 py-3">{who(e.userId)}</td>
              <td className="px-4 py-3 text-xs text-slate-600">
                {typeof d.module === 'string'
                  ? `${MODULE_LABELS[d.module as PermissionModule] ?? d.module} : ${ACTION_LABELS[d.action as PermissionAction] ?? String(d.action)}`
                  : ''}
                {typeof d.reason === 'string' ? ` (${d.reason})` : ''}
                {typeof d.login === 'string' ? `identifiant « ${d.login} »` : ''}
              </td>
            </tr>
          );
        })}
      </Table>
    </Card>
  );
}
