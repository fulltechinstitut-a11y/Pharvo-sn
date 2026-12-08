import {
  ACTION_LABELS,
  ACTIONS,
  MODULE_LABELS,
  MODULES,
  type PermissionAction,
  type PermissionGrant,
  type PermissionLimits,
  type PermissionModule,
  type PermissionScope,
} from '@pharvo/domain';
import { useEffect, useState } from 'react';
import { get, post } from '../api';
import { useSession } from '../session';
import type { Device, Group, Role, RoleTemplate } from '../types';
import {
  Badge,
  Button,
  Card,
  ErrorBox,
  Field,
  formatDate,
  inputClass,
  Modal,
  Notice,
  PageHeader,
  ReasonModal,
  useAction,
  useResource,
} from '../ui';

const SCOPE_LABELS: Record<PermissionScope, string> = {
  all: 'Tout',
  team: 'Son équipe',
  own: 'Soi-même',
};

const key = (m: PermissionModule, a: PermissionAction) => `${m}:${a}`;

function limitsSummary(g: PermissionGrant): string[] {
  const l = g.limits;
  const out: string[] = [];
  if (g.scope !== 'all') out.push(SCOPE_LABELS[g.scope]);
  if (l.maxAmountXof !== undefined) out.push(`≤ ${l.maxAmountXof.toLocaleString('fr-FR')} F`);
  if (l.secondApprovalAboveXof !== undefined)
    out.push(`2ᵉ validation > ${l.secondApprovalAboveXof.toLocaleString('fr-FR')} F`);
  if (l.hours) out.push(`${l.hours.from}–${l.hours.to}`);
  if (l.deviceIds) out.push(`${l.deviceIds.length} poste(s)`);
  if (l.groupIds) out.push(`${l.groupIds.length} groupe(s)`);
  if (l.validFrom || l.validUntil) out.push('période');
  return out;
}

export function RolesScreen() {
  const { can } = useSession();
  const roles = useResource(() => get<Role[]>('/roles'));
  const templates = useResource(() => get<RoleTemplate[]>('/roles/templates'));
  const [selected, setSelected] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const role = roles.data?.find((r) => r.id === selected) ?? null;

  return (
    <>
      <PageHeader
        title="Rôles et permissions"
        subtitle="Un rôle porte des permissions par module et par action, éventuellement limitées (poste, horaire, période, groupe, montant). Chaque modification est historisée avec son motif."
        actions={
          can('roles_permissions', 'create') && (
            <Button onClick={() => setCreating(true)}>Nouveau rôle</Button>
          )
        }
      />
      <ErrorBox error={roles.error} />
      <div className="grid gap-6 xl:grid-cols-[18rem_1fr]">
        <Card className="h-fit p-2">
          <ul className="space-y-1">
            {(roles.data ?? []).map((r) => (
              <li key={r.id}>
                <button
                  type="button"
                  onClick={() => setSelected(r.id)}
                  className={`w-full rounded-md px-3 py-2 text-left text-sm hover:bg-slate-50 ${
                    r.id === selected ? 'bg-pharvo-50 ring-1 ring-pharvo-200' : ''
                  } ${r.status === 'archived' ? 'opacity-50' : ''}`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium">{r.name}</span>
                    {r.status === 'archived' ? (
                      <Badge>Archivé</Badge>
                    ) : (
                      <span className="text-xs text-slate-500">{r.activeAssignments} pers.</span>
                    )}
                  </div>
                  <div className="text-xs text-slate-500">
                    {r.templateKey ? 'Modèle' : 'Personnalisé'} · v{r.version}
                  </div>
                </button>
              </li>
            ))}
          </ul>
        </Card>
        {role ? (
          <RoleEditor
            key={`${role.id}:${role.version}:${role.status}`}
            role={role}
            template={templates.data?.find((t) => t.key === role.templateKey) ?? null}
            onChanged={roles.reload}
          />
        ) : (
          <Card className="p-8 text-center text-sm text-slate-500">
            Choisissez un rôle pour voir et modifier sa matrice de permissions.
          </Card>
        )}
      </div>
      {creating && (
        <CreateRoleModal
          templates={templates.data ?? []}
          onClose={() => setCreating(false)}
          onCreated={(id) => {
            setCreating(false);
            setSelected(id);
            roles.reload();
          }}
        />
      )}
    </>
  );
}

function CreateRoleModal({
  templates,
  onClose,
  onCreated,
}: {
  templates: RoleTemplate[];
  onClose: () => void;
  onCreated: (id: string) => void;
}) {
  const [name, setName] = useState('');
  const [templateKey, setTemplateKey] = useState('');
  const { busy, error, run } = useAction();
  return (
    <Modal title="Nouveau rôle" onClose={onClose}>
      <Field label="Nom" hint="Ex. : Caissier de nuit, Pharmacien adjoint">
        <input
          className={inputClass}
          value={name}
          onChange={(e) => setName(e.target.value)}
          autoFocus
        />
      </Field>
      <Field
        label="Partir d'un modèle"
        hint="Les permissions du modèle sont copiées ; vous pourrez les modifier."
      >
        <select
          className={inputClass}
          value={templateKey}
          onChange={(e) => setTemplateKey(e.target.value)}
        >
          <option value="">Rôle vide</option>
          {templates.map((t) => (
            <option key={t.key} value={t.key}>
              {t.name}
            </option>
          ))}
        </select>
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
              const r = await post<Role>('/roles', {
                name,
                ...(templateKey ? { templateKey } : { permissions: [] }),
              });
              onCreated(r.id);
            })
          }
        >
          Créer
        </Button>
      </div>
    </Modal>
  );
}

function RoleEditor({
  role,
  template,
  onChanged,
}: {
  role: Role;
  template: RoleTemplate | null;
  onChanged: () => void;
}) {
  const { can, permissions: mine } = useSession();
  const [grants, setGrants] = useState<Map<string, PermissionGrant>>(
    () => new Map(role.permissions.map((g) => [key(g.module, g.action), g])),
  );
  const [editing, setEditing] = useState<PermissionGrant | null>(null);
  const [saving, setSaving] = useState(false);
  const [archiving, setArchiving] = useState(false);
  const holdsRole = mine.roles.some((r) => r.id === role.id);
  const editable = role.status === 'active' && can('roles_permissions', 'configure') && !holdsRole;
  const delegable = new Set((template?.delegable ?? []).map((d) => key(d.module, d.action)));
  const original = JSON.stringify(
    [...new Map(role.permissions.map((g) => [key(g.module, g.action), g])).entries()].sort(),
  );
  const dirty = JSON.stringify([...grants.entries()].sort()) !== original;

  const toggle = (m: PermissionModule, a: PermissionAction) => {
    const next = new Map(grants);
    const k = key(m, a);
    if (next.has(k)) next.delete(k);
    else next.set(k, { module: m, action: a, scope: 'all', limits: {} });
    setGrants(next);
  };

  return (
    <Card>
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 p-5">
        <div>
          <h2 className="text-lg font-semibold">
            {role.name} {role.status === 'archived' && <Badge>Archivé</Badge>}
          </h2>
          {role.description && <p className="mt-1 text-sm text-slate-600">{role.description}</p>}
          <p className="mt-1 text-xs text-slate-500">
            Version {role.version} · modifié le {formatDate(role.updatedAt)} ·{' '}
            {role.activeAssignments} personne(s)
          </p>
        </div>
        {editable && (
          <div className="flex gap-2">
            <Button
              variant="secondary"
              disabled={!dirty}
              onClick={() =>
                setGrants(new Map(role.permissions.map((g) => [key(g.module, g.action), g])))
              }
            >
              Annuler les changements
            </Button>
            <Button disabled={!dirty} onClick={() => setSaving(true)}>
              Enregistrer
            </Button>
            <Button variant="secondary" onClick={() => setArchiving(true)}>
              Archiver
            </Button>
          </div>
        )}
      </div>
      {holdsRole && (
        <div className="px-5 pt-4">
          <Notice>Vous détenez ce rôle : vous ne pouvez pas le modifier vous-même.</Notice>
        </div>
      )}
      <div className="overflow-x-auto p-5">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-xs uppercase tracking-wide text-slate-500">
              <th className="py-2 pr-4 text-left font-medium">Module</th>
              {ACTIONS.map((a) => (
                <th key={a} className="px-2 py-2 text-center font-medium">
                  {ACTION_LABELS[a]}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {MODULES.map((m) => (
              <tr key={m}>
                <td className="py-2 pr-4 font-medium text-slate-700">{MODULE_LABELS[m]}</td>
                {ACTIONS.map((a) => {
                  const g = grants.get(key(m, a));
                  const isDelegable = delegable.has(key(m, a));
                  const summary = g ? limitsSummary(g) : [];
                  return (
                    <td key={a} className="px-2 py-2 text-center align-top">
                      <div
                        className={`inline-flex min-w-16 flex-col items-center gap-1 rounded-md p-1 ${
                          isDelegable && !g ? 'ring-1 ring-dashed ring-amber-300' : ''
                        }`}
                        title={
                          isDelegable ? 'Droit délégable (d) selon la matrice du PRD' : undefined
                        }
                      >
                        <input
                          type="checkbox"
                          aria-label={`${MODULE_LABELS[m]} — ${ACTION_LABELS[a]}`}
                          checked={Boolean(g)}
                          disabled={!editable}
                          onChange={() => toggle(m, a)}
                          className="h-4 w-4 accent-pharvo-600"
                        />
                        {g && (summary.length > 0 || editable) && (
                          <button
                            type="button"
                            disabled={!editable}
                            onClick={() => setEditing(g)}
                            className="text-[10px] leading-tight text-pharvo-700 hover:underline disabled:text-slate-500 disabled:no-underline"
                          >
                            {summary.length ? summary.join(' · ') : 'limites…'}
                          </button>
                        )}
                        {isDelegable && !g && (
                          <span className="text-[10px] text-amber-700">(d)</span>
                        )}
                      </div>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
        <p className="mt-3 text-xs text-slate-500">
          (d) : droit accordé seulement sur délégation explicite selon la matrice par défaut du PRD.
        </p>
      </div>
      {editing && (
        <LimitsModal
          grant={editing}
          onClose={() => setEditing(null)}
          onSave={(g) => {
            setGrants(new Map(grants).set(key(g.module, g.action), g));
            setEditing(null);
          }}
        />
      )}
      {saving && (
        <ReasonModal
          title={`Modifier « ${role.name} »`}
          description={`${role.activeAssignments} personne(s) détiennent ce rôle : le changement s'applique immédiatement. L'état avant / après sera conservé.`}
          confirmLabel="Enregistrer"
          onClose={() => setSaving(false)}
          onConfirm={async (reason) => {
            await post(`/roles/${role.id}`, { permissions: [...grants.values()], reason });
            onChanged();
          }}
        />
      )}
      {archiving && (
        <ReasonModal
          title={`Archiver « ${role.name} »`}
          description="Les personnes qui détiennent ce rôle perdent immédiatement ses permissions."
          confirmLabel="Archiver"
          danger
          onClose={() => setArchiving(false)}
          onConfirm={async (reason) => {
            await post(`/roles/${role.id}/archive`, { reason });
            onChanged();
          }}
        />
      )}
    </Card>
  );
}

const toLocalInput = (iso?: string) => (iso ? new Date(iso).toISOString().slice(0, 10) : '');

function LimitsModal({
  grant,
  onClose,
  onSave,
}: {
  grant: PermissionGrant;
  onClose: () => void;
  onSave: (g: PermissionGrant) => void;
}) {
  const { can } = useSession();
  const l = grant.limits;
  const [scope, setScope] = useState<PermissionScope>(grant.scope);
  const [maxAmount, setMaxAmount] = useState(l.maxAmountXof?.toString() ?? '');
  const [secondAbove, setSecondAbove] = useState(l.secondApprovalAboveXof?.toString() ?? '');
  const [hours, setHours] = useState({ from: l.hours?.from ?? '', to: l.hours?.to ?? '' });
  const [validFrom, setValidFrom] = useState(toLocalInput(l.validFrom));
  const [validUntil, setValidUntil] = useState(toLocalInput(l.validUntil));
  const [deviceIds, setDeviceIds] = useState<string[]>(l.deviceIds ?? []);
  const [groupIds, setGroupIds] = useState<string[]>(l.groupIds ?? []);
  const [devices, setDevices] = useState<Device[]>([]);
  const [groups, setGroups] = useState<Group[]>([]);

  useEffect(() => {
    if (can('settings', 'view'))
      void get<Device[]>('/devices')
        .then(setDevices)
        .catch(() => setDevices([]));
    if (can('users_groups', 'view'))
      void get<Group[]>('/groups')
        .then(setGroups)
        .catch(() => setGroups([]));
  }, [can]);

  const toggle = (list: string[], id: string) =>
    list.includes(id) ? list.filter((x) => x !== id) : [...list, id];
  const hoursOk = (!hours.from && !hours.to) || (hours.from && hours.to && hours.from !== hours.to);

  const save = () => {
    const limits: PermissionLimits = {};
    if (maxAmount) limits.maxAmountXof = Number(maxAmount);
    if (secondAbove) limits.secondApprovalAboveXof = Number(secondAbove);
    if (hours.from && hours.to) limits.hours = { from: hours.from, to: hours.to };
    if (validFrom) limits.validFrom = new Date(`${validFrom}T00:00:00Z`).toISOString();
    if (validUntil) limits.validUntil = new Date(`${validUntil}T23:59:59Z`).toISOString();
    if (deviceIds.length) limits.deviceIds = deviceIds;
    if (groupIds.length) limits.groupIds = groupIds;
    onSave({ ...grant, scope, limits });
  };

  return (
    <Modal
      title={`${MODULE_LABELS[grant.module]} — ${ACTION_LABELS[grant.action]}`}
      onClose={onClose}
      wide
    >
      <div className="grid gap-4 md:grid-cols-2">
        <Field label="Portée">
          <select
            className={inputClass}
            value={scope}
            onChange={(e) => setScope(e.target.value as PermissionScope)}
          >
            <option value="all">Tout</option>
            <option value="team">Son équipe (groupes dont il est responsable)</option>
            <option value="own">Soi-même (ses propres éléments)</option>
          </select>
        </Field>
        <div className="grid grid-cols-2 gap-2">
          <Field label="Plage horaire : de" hint="Heure de Dakar">
            <input
              className={inputClass}
              type="time"
              value={hours.from}
              onChange={(e) => setHours({ ...hours, from: e.target.value })}
            />
          </Field>
          <Field label="à" hint="22:00 → 06:00 passe minuit">
            <input
              className={inputClass}
              type="time"
              value={hours.to}
              onChange={(e) => setHours({ ...hours, to: e.target.value })}
            />
          </Field>
        </div>
        <Field label="Montant maximal par opération (F CFA)">
          <input
            className={inputClass}
            type="number"
            min={1}
            step={1}
            value={maxAmount}
            onChange={(e) => setMaxAmount(e.target.value)}
          />
        </Field>
        <Field
          label="Double validation au-delà de (F CFA)"
          hint="L'opération restera en attente d'un second validateur."
        >
          <input
            className={inputClass}
            type="number"
            min={0}
            step={1}
            value={secondAbove}
            onChange={(e) => setSecondAbove(e.target.value)}
          />
        </Field>
        <Field label="Valable à partir du">
          <input
            className={inputClass}
            type="date"
            value={validFrom}
            onChange={(e) => setValidFrom(e.target.value)}
          />
        </Field>
        <Field label="Valable jusqu'au">
          <input
            className={inputClass}
            type="date"
            value={validUntil}
            onChange={(e) => setValidUntil(e.target.value)}
          />
        </Field>
      </div>
      {devices.length > 0 && (
        <Field label="Uniquement sur ces postes" hint="Aucun coché : tous les postes.">
          <div className="flex flex-wrap gap-3">
            {devices
              .filter((d) => d.status === 'active')
              .map((d) => (
                <label key={d.id} className="flex items-center gap-1 text-sm">
                  <input
                    type="checkbox"
                    checked={deviceIds.includes(d.id)}
                    onChange={() => setDeviceIds(toggle(deviceIds, d.id))}
                  />
                  {d.name}
                </label>
              ))}
          </div>
        </Field>
      )}
      {groups.length > 0 && (
        <Field
          label="Uniquement pour les membres de ces groupes"
          hint="Aucun coché : sans condition de groupe."
        >
          <div className="flex flex-wrap gap-3">
            {groups
              .filter((g) => g.status === 'active')
              .map((g) => (
                <label key={g.id} className="flex items-center gap-1 text-sm">
                  <input
                    type="checkbox"
                    checked={groupIds.includes(g.id)}
                    onChange={() => setGroupIds(toggle(groupIds, g.id))}
                  />
                  {g.name}
                </label>
              ))}
          </div>
        </Field>
      )}
      {!hoursOk && (
        <ErrorBox error="Renseignez les deux heures de la plage, différentes l'une de l'autre." />
      )}
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onClose}>
          Annuler
        </Button>
        <Button disabled={!hoursOk} onClick={save}>
          Appliquer
        </Button>
      </div>
      <p className="text-xs text-slate-500">
        Les changements ne sont enregistrés qu'après « Enregistrer » sur le rôle, avec un motif.
      </p>
    </Modal>
  );
}
