import { useState } from 'react';
import { get, post } from '../api';
import { useSession } from '../session';
import type { Group, Membership, User } from '../types';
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

const FUNCTIONS = [
  'Caissier',
  'Vendeur',
  'Préparateur',
  'Réceptionnaire',
  'Pharmacien',
  'Responsable de shift',
];
const COLORS = ['#0f766e', '#1d4ed8', '#7c3aed', '#c2410c', '#b91c1c', '#4d7c0f'];

/** datetime-local (heure locale du poste) → ISO UTC. */
const toIso = (local: string) => new Date(local).toISOString();

export function GroupsScreen() {
  const { can } = useSession();
  const groups = useResource(() => get<Group[]>('/groups'));
  const [selected, setSelected] = useState<string | null>(null);
  const [editing, setEditing] = useState<Group | 'new' | null>(null);
  const group = groups.data?.find((g) => g.id === selected) ?? null;

  return (
    <>
      <PageHeader
        title="Groupes et équipes"
        subtitle="Un groupe organise le travail (équipe Matin, Nuit, Remplaçants…). Il ne donne aucun droit : les droits viennent des rôles, et chaque membre signe avec son propre compte."
        actions={
          can('users_groups', 'create') && (
            <Button onClick={() => setEditing('new')}>Nouveau groupe</Button>
          )
        }
      />
      <ErrorBox error={groups.error} />
      <div className="grid gap-6 lg:grid-cols-[18rem_1fr]">
        <Card className="h-fit p-2">
          {(groups.data ?? []).length === 0 && (
            <p className="p-4 text-sm text-slate-500">Aucun groupe.</p>
          )}
          <ul className="space-y-1">
            {(groups.data ?? []).map((g) => (
              <li key={g.id}>
                <button
                  type="button"
                  onClick={() => setSelected(g.id)}
                  className={`flex w-full items-center gap-3 rounded-md px-3 py-2 text-left text-sm hover:bg-slate-50 ${
                    g.id === selected ? 'bg-pharvo-50 ring-1 ring-pharvo-200' : ''
                  } ${g.status === 'archived' ? 'opacity-50' : ''}`}
                >
                  <span
                    className="h-3 w-3 shrink-0 rounded-full"
                    style={{ background: g.color ?? '#94a3b8' }}
                  />
                  <span className="flex-1 font-medium">{g.name}</span>
                  {g.status === 'archived' ? (
                    <Badge>Archivé</Badge>
                  ) : (
                    <span className="text-xs text-slate-500">{g.activeMembers} membre(s)</span>
                  )}
                </button>
              </li>
            ))}
          </ul>
        </Card>
        {group ? (
          <GroupDetail
            key={group.id}
            group={group}
            onEdit={() => setEditing(group)}
            onChanged={groups.reload}
          />
        ) : (
          <Card className="p-8 text-center text-sm text-slate-500">
            Choisissez un groupe pour voir ses membres.
          </Card>
        )}
      </div>
      {editing && (
        <GroupForm
          group={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={(id) => {
            setEditing(null);
            setSelected(id);
            groups.reload();
          }}
        />
      )}
    </>
  );
}

function GroupForm({
  group,
  onClose,
  onSaved,
}: {
  group: Group | null;
  onClose: () => void;
  onSaved: (id: string) => void;
}) {
  const [name, setName] = useState(group?.name ?? '');
  const [description, setDescription] = useState(group?.description ?? '');
  const [color, setColor] = useState(group?.color ?? COLORS[0]!);
  const { busy, error, run } = useAction();
  return (
    <Modal title={group ? 'Modifier le groupe' : 'Nouveau groupe'} onClose={onClose}>
      <Field label="Nom" hint="Ex. : Matin, Soir, Nuit, Week-end, Remplaçants, Inventaire">
        <input
          className={inputClass}
          value={name}
          onChange={(e) => setName(e.target.value)}
          autoFocus
        />
      </Field>
      <Field label="Description (facultatif)" hint="Ex. : horaires indicatifs 7 h – 14 h">
        <input
          className={inputClass}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
        />
      </Field>
      <Field label="Couleur">
        <div className="flex gap-2">
          {COLORS.map((c) => (
            <button
              key={c}
              type="button"
              aria-label={c}
              onClick={() => setColor(c)}
              className={`h-7 w-7 rounded-full ${c === color ? 'ring-2 ring-slate-900 ring-offset-2' : ''}`}
              style={{ background: c }}
            />
          ))}
        </div>
      </Field>
      <ErrorBox error={error} />
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onClose}>
          Annuler
        </Button>
        <Button
          disabled={busy || !name.trim()}
          onClick={() =>
            void run(async () => {
              const body = { name, description: description.trim() || null, color };
              const saved = await post<Group>(group ? `/groups/${group.id}` : '/groups', body);
              onSaved(saved.id);
            })
          }
        >
          Enregistrer
        </Button>
      </div>
    </Modal>
  );
}

function GroupDetail({
  group,
  onEdit,
  onChanged,
}: {
  group: Group;
  onEdit: () => void;
  onChanged: () => void;
}) {
  const { can } = useSession();
  const [at, setAt] = useState('');
  const members = useResource(
    () =>
      get<Membership[]>(
        `/groups/${group.id}/members${at ? `?at=${encodeURIComponent(toIso(at))}` : ''}`,
      ),
    [group.id, at],
  );
  const [adding, setAdding] = useState(false);
  const [ending, setEnding] = useState<Membership | null>(null);
  const [archiving, setArchiving] = useState(false);
  const now = Date.now();
  const isCurrent = (m: Membership) =>
    Date.parse(m.startsAt) <= now && (!m.endsAt || Date.parse(m.endsAt) > now);
  const isFuture = (m: Membership) => Date.parse(m.startsAt) > now;
  const active = group.status === 'active';
  const reload = () => {
    members.reload();
    onChanged();
  };

  return (
    <Card>
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 p-5">
        <div>
          <div className="flex items-center gap-2">
            <span
              className="h-3 w-3 rounded-full"
              style={{ background: group.color ?? '#94a3b8' }}
            />
            <h2 className="text-lg font-semibold">{group.name}</h2>
            {!active && <Badge>Archivé</Badge>}
          </div>
          {group.description && <p className="mt-1 text-sm text-slate-600">{group.description}</p>}
        </div>
        {active && (
          <div className="flex gap-2">
            {can('users_groups', 'create') && (
              <Button onClick={() => setAdding(true)}>Ajouter un membre</Button>
            )}
            {can('users_groups', 'configure') && (
              <>
                <Button variant="secondary" onClick={onEdit}>
                  Modifier
                </Button>
                <Button variant="secondary" onClick={() => setArchiving(true)}>
                  Archiver
                </Button>
              </>
            )}
          </div>
        )}
      </div>
      <div className="flex flex-wrap items-end gap-2 px-5 pt-4">
        <Field
          label="Composition à une date passée"
          hint="Pour savoir qui travaillait dans cette équipe à un instant donné."
        >
          <input
            className={inputClass}
            type="datetime-local"
            value={at}
            onChange={(e) => setAt(e.target.value)}
          />
        </Field>
        {at && (
          <Button variant="ghost" onClick={() => setAt('')}>
            Tout l'historique
          </Button>
        )}
      </div>
      <ErrorBox error={members.error} />
      <Table
        head={['Membre', 'Fonction', 'Du', 'Au', 'État', '']}
        empty={at ? 'Personne à cette date.' : 'Aucun membre.'}
      >
        {(members.data ?? []).map((m) => (
          <tr key={m.id} className={!isCurrent(m) && !isFuture(m) ? 'text-slate-400' : ''}>
            <td className="px-4 py-3 font-medium">
              {m.userFullName} {m.isLead && <Badge tone="teal">Responsable</Badge>}
              {m.replacesUserId && (
                <div className="text-xs text-amber-700">Remplacement temporaire</div>
              )}
            </td>
            <td className="px-4 py-3">{m.jobFunction ?? '—'}</td>
            <td className="px-4 py-3 text-xs">{formatDate(m.startsAt)}</td>
            <td className="px-4 py-3 text-xs">
              {formatDate(m.endsAt)}
              {m.endReason && <div className="text-slate-400">{m.endReason}</div>}
            </td>
            <td className="px-4 py-3">
              {isCurrent(m) ? (
                <Badge tone="green">En cours</Badge>
              ) : isFuture(m) ? (
                <Badge tone="amber">À venir</Badge>
              ) : (
                <Badge>Terminée</Badge>
              )}
            </td>
            <td className="px-4 py-3 text-right">
              {active && can('users_groups', 'configure') && (isCurrent(m) || isFuture(m)) && (
                <Button variant="ghost" onClick={() => setEnding(m)}>
                  Clôturer
                </Button>
              )}
            </td>
          </tr>
        ))}
      </Table>
      {adding && <AddMemberModal group={group} onClose={() => setAdding(false)} onAdded={reload} />}
      {ending && (
        <ReasonModal
          title={`Clôturer l'affectation de ${ending.userFullName}`}
          description="L'affectation reste dans l'historique avec sa date de fin."
          confirmLabel="Clôturer"
          onClose={() => setEnding(null)}
          onConfirm={async (reason) => {
            await post(`/memberships/${ending.id}/end`, { reason });
            reload();
          }}
        />
      )}
      {archiving && (
        <ReasonModal
          title={`Archiver le groupe « ${group.name} »`}
          description="Les affectations en cours sont clôturées ; le groupe et son historique restent consultables."
          confirmLabel="Archiver"
          danger
          onClose={() => setArchiving(false)}
          onConfirm={async (reason) => {
            await post(`/groups/${group.id}/archive`, { reason });
            onChanged();
          }}
        />
      )}
    </Card>
  );
}

function AddMemberModal({
  group,
  onClose,
  onAdded,
}: {
  group: Group;
  onClose: () => void;
  onAdded: () => void;
}) {
  const users = useResource(() => get<User[]>('/users'));
  const [form, setForm] = useState({
    userId: '',
    jobFunction: '',
    isLead: false,
    startsAt: '',
    endsAt: '',
    replacement: false,
    replacesUserId: '',
    reason: '',
  });
  const { busy, error, run } = useAction();
  const candidates = (users.data ?? []).filter((u) => u.status !== 'disabled' && !u.isOwner);
  const set = <K extends keyof typeof form>(k: K, v: (typeof form)[K]) =>
    setForm({ ...form, [k]: v });
  const invalid = !form.userId || (form.replacement && (!form.replacesUserId || !form.endsAt));

  return (
    <Modal title={`Ajouter un membre — ${group.name}`} onClose={onClose}>
      <Field label="Employé">
        <select
          className={inputClass}
          value={form.userId}
          onChange={(e) => set('userId', e.target.value)}
        >
          <option value="">Choisir…</option>
          {candidates.map((u) => (
            <option key={u.id} value={u.id}>
              {u.fullName} ({u.login})
            </option>
          ))}
        </select>
      </Field>
      <Field label="Fonction dans l'équipe" hint="Descriptive : elle ne donne aucun droit.">
        <input
          className={inputClass}
          list="functions"
          value={form.jobFunction}
          onChange={(e) => set('jobFunction', e.target.value)}
        />
        <datalist id="functions">
          {FUNCTIONS.map((f) => (
            <option key={f} value={f} />
          ))}
        </datalist>
      </Field>
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={form.isLead}
          onChange={(e) => set('isLead', e.target.checked)}
        />
        Responsable du groupe (suivi de l'équipe, sans droit d'administration)
      </label>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Début" hint="Vide : maintenant">
          <input
            className={inputClass}
            type="datetime-local"
            value={form.startsAt}
            onChange={(e) => set('startsAt', e.target.value)}
          />
        </Field>
        <Field label="Fin" hint="Vide : sans date de fin">
          <input
            className={inputClass}
            type="datetime-local"
            value={form.endsAt}
            onChange={(e) => set('endsAt', e.target.value)}
          />
        </Field>
      </div>
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={form.replacement}
          onChange={(e) => set('replacement', e.target.checked)}
        />
        Remplacement temporaire
      </label>
      {form.replacement && (
        <Field
          label="Personne remplacée"
          hint="Une date de fin est obligatoire pour un remplacement."
        >
          <select
            className={inputClass}
            value={form.replacesUserId}
            onChange={(e) => set('replacesUserId', e.target.value)}
          >
            <option value="">Choisir…</option>
            {(users.data ?? [])
              .filter((u) => u.id !== form.userId && !u.isOwner)
              .map((u) => (
                <option key={u.id} value={u.id}>
                  {u.fullName}
                </option>
              ))}
          </select>
        </Field>
      )}
      <Field label="Motif (facultatif)">
        <input
          className={inputClass}
          value={form.reason}
          onChange={(e) => set('reason', e.target.value)}
        />
      </Field>
      <ErrorBox error={error ?? users.error} />
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onClose}>
          Annuler
        </Button>
        <Button
          disabled={busy || invalid}
          onClick={() =>
            void run(() =>
              post(`/groups/${group.id}/members`, {
                userId: form.userId,
                jobFunction: form.jobFunction.trim() || null,
                isLead: form.isLead,
                ...(form.startsAt ? { startsAt: toIso(form.startsAt) } : {}),
                ...(form.endsAt ? { endsAt: toIso(form.endsAt) } : {}),
                ...(form.replacement ? { replacesUserId: form.replacesUserId } : {}),
                ...(form.reason.trim().length >= 3 ? { reason: form.reason.trim() } : {}),
              }),
            ).then((ok) => {
              if (ok) {
                onAdded();
                onClose();
              }
            })
          }
        >
          Ajouter
        </Button>
      </div>
    </Modal>
  );
}
