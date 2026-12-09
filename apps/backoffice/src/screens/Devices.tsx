import { useState } from 'react';
import { get, post } from '../api';
import { deviceStore } from '../device';
import { useSession } from '../session';
import type { Device } from '../types';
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
  Table,
  useAction,
  useResource,
} from '../ui';

const KIND = { pos: 'Poste de caisse', backoffice: 'Back-office' } as const;

/** Postes autorisés : seul le titulaire enregistre ou retire un poste. */
export function DevicesScreen() {
  const { me } = useSession();
  const devices = useResource(() => get<Device[]>('/devices'));
  const [registering, setRegistering] = useState(false);
  const [revoking, setRevoking] = useState<Device | null>(null);
  const current = deviceStore.get()?.id;

  return (
    <>
      <PageHeader
        title="Postes (appareils)"
        subtitle="Les téléphones, tablettes et ordinateurs autorisés à ouvrir PHARVO. Retirer un appareil coupe immédiatement toutes ses sessions."
        actions={
          me.isOwner && (
            <Button variant="secondary" onClick={() => setRegistering(true)}>
              Préparer un poste à l'avance
            </Button>
          )
        }
      />
      <Notice>
        <strong>Ajouter un appareil, c'est simple :</strong> ouvrez PHARVO sur le nouveau téléphone,
        la nouvelle tablette ou le nouvel ordinateur, puis le titulaire saisit son identifiant, son
        mot de passe et son code à 6 chiffres. L'appareil apparaît ensuite dans cette liste.
      </Notice>
      <ErrorBox error={devices.error} />
      <div className="mt-4 space-y-2 md:hidden">
        {(devices.data ?? []).map((d) => (
          <Card key={d.id} className={`p-3 text-sm ${d.status === 'revoked' ? 'opacity-60' : ''}`}>
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="font-medium">
                  {d.name}{' '}
                  {d.id === current && (
                    <span className="text-xs text-slate-400">(cet appareil)</span>
                  )}
                </div>
                <div className="text-xs text-slate-500">
                  {KIND[d.kind]} · {formatDate(d.createdAt)}
                </div>
              </div>
              {d.status === 'active' ? <Badge tone="green">Actif</Badge> : <Badge>Retiré</Badge>}
            </div>
            {me.isOwner && d.status === 'active' && d.id !== current && (
              <Button variant="ghost" className="mt-2" onClick={() => setRevoking(d)}>
                Retirer
              </Button>
            )}
          </Card>
        ))}
      </div>
      <Card className="mt-4 hidden md:block">
        <Table head={['Nom', 'Type', 'Statut', 'Enregistré le', '']}>
          {(devices.data ?? []).map((d) => (
            <tr key={d.id} className={d.status === 'revoked' ? 'text-slate-400' : ''}>
              <td className="px-4 py-3 font-medium">
                {d.name}{' '}
                {d.id === current && <span className="text-xs text-slate-400">(cet appareil)</span>}
                <div className="font-mono text-[11px] text-slate-400">{d.id}</div>
              </td>
              <td className="px-4 py-3">{KIND[d.kind]}</td>
              <td className="px-4 py-3">
                {d.status === 'active' ? <Badge tone="green">Actif</Badge> : <Badge>Retiré</Badge>}
              </td>
              <td className="px-4 py-3 text-xs text-slate-500">{formatDate(d.createdAt)}</td>
              <td className="px-4 py-3 text-right">
                {me.isOwner && d.status === 'active' && d.id !== current && (
                  <Button variant="ghost" onClick={() => setRevoking(d)}>
                    Retirer
                  </Button>
                )}
              </td>
            </tr>
          ))}
        </Table>
      </Card>
      {registering && (
        <RegisterModal
          onClose={() => {
            setRegistering(false);
            devices.reload();
          }}
        />
      )}
      {revoking && (
        <ReasonModal
          title={`Retirer le poste « ${revoking.name} »`}
          description="Toutes les sessions ouvertes sur ce poste seront coupées."
          confirmLabel="Retirer"
          danger
          onClose={() => setRevoking(null)}
          onConfirm={async (reason) => {
            await post(`/devices/${revoking.id}/revoke`, { reason });
            devices.reload();
          }}
        />
      )}
    </>
  );
}

function RegisterModal({ onClose }: { onClose: () => void }) {
  const [name, setName] = useState('');
  const [kind, setKind] = useState<'pos' | 'backoffice'>('pos');
  const [created, setCreated] = useState<{ device: Device; secret: string } | null>(null);
  const { busy, error, run } = useAction();

  if (created) {
    return (
      <Modal title="Poste enregistré" onClose={onClose}>
        <Notice>
          Notez ces informations maintenant : le secret ne sera <strong>plus jamais affiché</strong>
          . Saisissez-les sur le poste « {created.device.name} » à sa première ouverture.
        </Notice>
        <Field label="Identifiant du poste">
          <code className="block break-all rounded bg-slate-100 p-2 text-xs">
            {created.device.id}
          </code>
        </Field>
        <Field label="Secret du poste">
          <code className="block break-all rounded bg-slate-100 p-2 text-xs">{created.secret}</code>
        </Field>
        <div className="flex justify-end">
          <Button onClick={onClose}>J'ai noté ces informations</Button>
        </div>
      </Modal>
    );
  }

  return (
    <Modal title="Préparer un poste à l'avance" onClose={onClose}>
      <p className="text-sm text-slate-600">
        Utile seulement si vous ne pouvez pas être devant l'appareil : PHARVO affiche deux codes à
        saisir sur le poste. Sinon, ouvrez simplement PHARVO sur l'appareil et connectez-vous.
      </p>
      <Field label="Nom" hint="Ex. : Caisse 1, Comptoir ordonnances, Bureau du titulaire">
        <input
          className={inputClass}
          value={name}
          onChange={(e) => setName(e.target.value)}
          autoFocus
        />
      </Field>
      <Field label="Type">
        <select
          className={inputClass}
          value={kind}
          onChange={(e) => setKind(e.target.value as 'pos' | 'backoffice')}
        >
          <option value="pos">Poste de caisse (connexion par PIN possible)</option>
          <option value="backoffice">Back-office (mot de passe uniquement)</option>
        </select>
      </Field>
      <ErrorBox error={error} />
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onClose}>
          Annuler
        </Button>
        <Button
          disabled={busy || name.trim().length < 2}
          onClick={() =>
            void run(async () =>
              setCreated(
                await post<{ device: Device; secret: string }>('/devices', { name, kind }),
              ),
            )
          }
        >
          Enregistrer
        </Button>
      </div>
    </Modal>
  );
}
