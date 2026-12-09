import { useState } from 'react';
import { get, post } from '../api';
import { useSession } from '../session';
import type { Assignment, Role, User } from '../types';
import {
  Badge,
  Button,
  Card,
  ErrorBox,
  Field,
  formatDate,
  inputClass,
  Modal,
  PageHeader,
  ReasonModal,
  Table,
  useAction,
  useResource,
} from '../ui';

const STATUS = {
  active: { label: 'Actif', tone: 'green' },
  suspended: { label: 'Suspendu', tone: 'amber' },
  disabled: { label: 'Désactivé', tone: 'slate' },
} as const;

type Transition = 'suspend' | 'reactivate' | 'disable';
const TRANSITIONS: Record<
  Transition,
  { label: string; title: string; text: string; danger: boolean }
> = {
  suspend: {
    label: 'Suspendre',
    title: 'Suspendre le compte',
    text: 'Ses sessions sont coupées immédiatement. Le compte pourra être réactivé.',
    danger: true,
  },
  reactivate: {
    label: 'Réactiver',
    title: 'Réactiver le compte',
    text: "L'employé pourra de nouveau se connecter.",
    danger: false,
  },
  disable: {
    label: 'Désactiver',
    title: 'Désactiver le compte (départ)',
    text: "L'accès est coupé ; l'historique reste consultable sous son nom et n'est jamais réattribué.",
    danger: true,
  },
};

export function UsersScreen() {
  const { can, me } = useSession();
  const users = useResource(() => get<User[]>('/users'));
  const [creating, setCreating] = useState(false);
  const [transition, setTransition] = useState<{ user: User; kind: Transition } | null>(null);
  const [pinFor, setPinFor] = useState<User | null>(null);
  const [rolesFor, setRolesFor] = useState<User | null>(null);
  const canConfigure = can('users_groups', 'configure');

  return (
    <>
      <PageHeader
        title="Utilisateurs"
        subtitle="Un compte par personne. Aucun compte n'est supprimé : un départ se traduit par une désactivation et les opérations restent signées du nom de leur auteur."
        actions={
          can('users_groups', 'create') && (
            <Button onClick={() => setCreating(true)}>Nouveau compte</Button>
          )
        }
      />
      <ErrorBox error={users.error} />
      <Card>
        <Table
          head={['Nom', 'Identifiant', 'Statut', 'Sécurité', 'Créé le', '']}
          empty="Aucun compte visible"
        >
          {(users.data ?? []).map((u) => (
            <tr key={u.id} className={u.status === 'disabled' ? 'text-slate-400' : ''}>
              <td className="px-4 py-3 font-medium">
                {u.fullName} {u.isOwner && <Badge tone="teal">Titulaire</Badge>}
                {u.id === me.id && <span className="ml-1 text-xs text-slate-400">(vous)</span>}
              </td>
              <td className="px-4 py-3 font-mono text-xs">{u.login}</td>
              <td className="px-4 py-3">
                <Badge tone={STATUS[u.status].tone}>{STATUS[u.status].label}</Badge>
              </td>
              <td className="px-4 py-3 text-xs text-slate-600">
                {u.isOwner
                  ? u.mfaEnabled
                    ? 'MFA activée'
                    : 'MFA à activer'
                  : u.hasPin
                    ? 'PIN défini'
                    : 'Sans PIN'}
              </td>
              <td className="px-4 py-3 text-xs text-slate-500">{formatDate(u.createdAt)}</td>
              <td className="px-4 py-3 text-right">
                <div className="flex justify-end gap-1">
                  {!u.isOwner && can('roles_permissions', 'view') && (
                    <Button variant="ghost" onClick={() => setRolesFor(u)}>
                      Rôles
                    </Button>
                  )}
                  {canConfigure && u.id !== me.id && (!u.isOwner || me.isOwner) && (
                    <>
                      {!u.isOwner && u.status !== 'disabled' && (
                        <Button variant="ghost" onClick={() => setPinFor(u)}>
                          PIN
                        </Button>
                      )}
                      {u.status === 'active' && (
                        <Button
                          variant="ghost"
                          onClick={() => setTransition({ user: u, kind: 'suspend' })}
                        >
                          Suspendre
                        </Button>
                      )}
                      {u.status !== 'active' && (
                        <Button
                          variant="ghost"
                          onClick={() => setTransition({ user: u, kind: 'reactivate' })}
                        >
                          Réactiver
                        </Button>
                      )}
                      {u.status !== 'disabled' && (
                        <Button
                          variant="ghost"
                          onClick={() => setTransition({ user: u, kind: 'disable' })}
                        >
                          Désactiver
                        </Button>
                      )}
                    </>
                  )}
                </div>
              </td>
            </tr>
          ))}
        </Table>
      </Card>

      {creating && (
        <CreateUserModal
          onClose={() => setCreating(false)}
          onCreated={() => {
            setCreating(false);
            users.reload();
          }}
        />
      )}
      {transition && (
        <ReasonModal
          title={`${TRANSITIONS[transition.kind].title} — ${transition.user.fullName}`}
          description={TRANSITIONS[transition.kind].text}
          confirmLabel={TRANSITIONS[transition.kind].label}
          danger={TRANSITIONS[transition.kind].danger}
          onClose={() => setTransition(null)}
          onConfirm={async (reason) => {
            await post(`/users/${transition.user.id}/${transition.kind}`, { reason });
            users.reload();
          }}
        />
      )}
      {pinFor && <PinModal user={pinFor} onClose={() => setPinFor(null)} onSaved={users.reload} />}
      {rolesFor && <UserRolesModal user={rolesFor} onClose={() => setRolesFor(null)} />}
    </>
  );
}

function CreateUserModal({ onClose, onCreated }: { onClose: () => void; onCreated: () => void }) {
  const [form, setForm] = useState({ fullName: '', login: '', password: '', pin: '' });
  const { busy, error, run } = useAction();
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) =>
    setForm({ ...form, [k]: e.target.value });
  return (
    <Modal title="Nouveau compte" onClose={onClose}>
      <Field label="Nom complet">
        <input className={inputClass} value={form.fullName} onChange={set('fullName')} autoFocus />
      </Field>
      <Field
        label="Identifiant"
        hint="3 à 40 caractères : lettres minuscules, chiffres, point, tiret. Ex. : moussa.fall"
      >
        <input className={inputClass} value={form.login} onChange={set('login')} />
      </Field>
      <Field
        label="Mot de passe provisoire"
        hint="10 caractères minimum, avec des lettres et des chiffres."
      >
        <input
          className={inputClass}
          type="password"
          value={form.password}
          onChange={set('password')}
          autoComplete="new-password"
        />
      </Field>
      <Field label="PIN de caisse (facultatif)" hint="4 à 6 chiffres, ni répétés ni consécutifs.">
        <input
          className={inputClass}
          inputMode="numeric"
          value={form.pin}
          onChange={set('pin')}
          maxLength={6}
        />
      </Field>
      <ErrorBox error={error} />
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onClose}>
          Annuler
        </Button>
        <Button
          disabled={busy || !form.fullName || !form.login || !form.password}
          onClick={() =>
            void run(() =>
              post('/users', {
                fullName: form.fullName,
                login: form.login,
                password: form.password,
                ...(form.pin ? { pin: form.pin } : {}),
              }),
            ).then((ok) => ok && onCreated())
          }
        >
          Créer le compte
        </Button>
      </div>
    </Modal>
  );
}

function PinModal({
  user,
  onClose,
  onSaved,
}: {
  user: User;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [pin, setPin] = useState('');
  const { busy, error, run } = useAction();
  return (
    <Modal title={`PIN de caisse — ${user.fullName}`} onClose={onClose}>
      <Field
        label="Nouveau PIN"
        hint="4 à 6 chiffres, ni répétés ni consécutifs. Communiquez-le en main propre."
      >
        <input
          className={inputClass}
          inputMode="numeric"
          maxLength={6}
          value={pin}
          onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))}
          autoFocus
        />
      </Field>
      <ErrorBox error={error} />
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onClose}>
          Annuler
        </Button>
        <Button
          disabled={busy || pin.length < 4}
          onClick={() =>
            void run(() => post(`/users/${user.id}/pin`, { pin })).then((ok) => {
              if (ok) {
                onSaved();
                onClose();
              }
            })
          }
        >
          Enregistrer
        </Button>
      </div>
    </Modal>
  );
}

/** Rôles d'un compte : attributions en cours et passées, attribution et retrait datés. */
function UserRolesModal({ user, onClose }: { user: User; onClose: () => void }) {
  const { can } = useSession();
  const assignments = useResource(
    () => get<Assignment[]>(`/roles/assignments?userId=${user.id}`),
    [user.id],
  );
  const roles = useResource(() => get<Role[]>('/roles'));
  const [roleId, setRoleId] = useState('');
  const [endsAt, setEndsAt] = useState('');
  const [revoking, setRevoking] = useState<Assignment | null>(null);
  const { busy, error, run } = useAction();
  const canEdit = can('roles_permissions', 'configure');
  const now = Date.now();
  const isActive = (a: Assignment) =>
    Date.parse(a.startsAt) <= now && (!a.endsAt || Date.parse(a.endsAt) > now);

  return (
    <Modal title={`Rôles — ${user.fullName}`} onClose={onClose} wide>
      <ErrorBox error={assignments.error} />
      <Table
        head={['Rôle', 'Du', 'Au', 'État', '']}
        empty="Aucun rôle : ce compte n'a aucun droit."
      >
        {(assignments.data ?? []).map((a) => {
          const active = isActive(a);
          const future = Date.parse(a.startsAt) > now;
          return (
            <tr key={a.id}>
              <td className="px-4 py-2 font-medium">{a.roleName}</td>
              <td className="px-4 py-2 text-xs">{formatDate(a.startsAt)}</td>
              <td className="px-4 py-2 text-xs">{formatDate(a.endsAt)}</td>
              <td className="px-4 py-2">
                {active ? (
                  <Badge tone="green">En cours</Badge>
                ) : future ? (
                  <Badge tone="amber">À venir</Badge>
                ) : (
                  <Badge>Terminé</Badge>
                )}
              </td>
              <td className="px-4 py-2 text-right">
                {canEdit && (active || future) && (
                  <Button variant="ghost" onClick={() => setRevoking(a)}>
                    Retirer
                  </Button>
                )}
              </td>
            </tr>
          );
        })}
      </Table>
      {canEdit && user.status !== 'disabled' && (
        <div className="flex flex-wrap items-end gap-2 border-t border-slate-200 pt-4">
          <div className="min-w-48 flex-1">
            <Field label="Attribuer un rôle">
              <select
                className={inputClass}
                value={roleId}
                onChange={(e) => setRoleId(e.target.value)}
              >
                <option value="">Choisir…</option>
                {(roles.data ?? [])
                  .filter((r) => r.status === 'active')
                  .map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name}
                    </option>
                  ))}
              </select>
            </Field>
          </div>
          <Field label="Jusqu'au (facultatif)">
            <input
              className={inputClass}
              type="date"
              value={endsAt}
              onChange={(e) => setEndsAt(e.target.value)}
            />
          </Field>
          <Button
            disabled={busy || !roleId}
            onClick={() =>
              void run(() =>
                post(`/roles/${roleId}/assign`, {
                  userId: user.id,
                  ...(endsAt ? { endsAt: new Date(`${endsAt}T23:59:59Z`).toISOString() } : {}),
                }),
              ).then((ok) => {
                if (ok) {
                  setRoleId('');
                  setEndsAt('');
                  assignments.reload();
                }
              })
            }
          >
            Attribuer
          </Button>
        </div>
      )}
      <ErrorBox error={error} />
      {revoking && (
        <ReasonModal
          title={`Retirer « ${revoking.roleName} »`}
          description="Le retrait prend effet immédiatement."
          confirmLabel="Retirer"
          danger
          onClose={() => setRevoking(null)}
          onConfirm={async (reason) => {
            await post(`/role-assignments/${revoking.id}/revoke`, { reason });
            assignments.reload();
          }}
        />
      )}
    </Modal>
  );
}
