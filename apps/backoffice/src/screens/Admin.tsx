import {
  ACCESS_LABELS,
  PLAN_KEYS,
  PLAN_LABELS,
  SIGNUP_STATUS_LABELS,
  signupActionAllowed,
  whatsappLink,
  type AccessReason,
  type PlanKey,
  type PublicContactsView,
  type SignupAction,
  type SignupStatus,
  type SubscriptionStatus,
} from '@pharvo/domain';
import QRCode from 'qrcode';
import { useEffect, useState, type FormEvent } from 'react';
import { ApiError } from '../api';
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

// --- Client de l'API d'administration : session distincte de celle des officines -------------

const TOKEN_KEY = 'pharvo.platform.session';
export const adminToken = {
  get: () => sessionStorage.getItem(TOKEN_KEY),
  set: (t: string) => sessionStorage.setItem(TOKEN_KEY, t),
  clear: () => sessionStorage.removeItem(TOKEN_KEY),
};

async function call<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
  const token = adminToken.get();
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method,
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, 'network', 'Serveur injoignable. Vérifiez la connexion.');
  }
  const text = await res.text();
  const data: unknown = text ? JSON.parse(text) : undefined;
  if (!res.ok) {
    const err = (data ?? {}) as { code?: string; message?: string };
    throw new ApiError(res.status, err.code ?? 'error', err.message ?? `Erreur ${res.status}`);
  }
  return data as T;
}

interface Me {
  email: string;
  fullName: string;
  mfaVerified: boolean;
  mfaEnrolled: boolean;
  mustChangePassword: boolean;
}

interface Signup {
  id: string;
  pharmacyName: string;
  city: string;
  address: string | null;
  ownerFullName: string;
  email: string;
  phone: string;
  licenseNumber: string | null;
  plan: PlanKey;
  message: string | null;
  status: SignupStatus;
  createdAt: string;
  decidedAt: string | null;
  decidedByName: string | null;
  decisionReason: string | null;
  activatedAt: string | null;
}

interface TenantRow {
  id: string;
  name: string;
  createdAt: string;
  ownerName: string | null;
  ownerLogin: string | null;
  activeDevices: number;
  lastActivityAt: string | null;
  subscription: {
    plan: PlanKey;
    status: SubscriptionStatus;
    trialEndsAt: string | null;
    paidUntil: string | null;
    access: { allowed: boolean; reason: AccessReason };
  } | null;
}

// --- Connexion --------------------------------------------------------------------------------

type Phase =
  | { name: 'loading' }
  | { name: 'login' }
  | { name: 'mfa'; enrolled: boolean }
  | { name: 'password' }
  | { name: 'ready'; me: Me };

/** Espace d'administration PHARVO (ADR-0010), à l'adresse /#/admin du back-office. */
export function AdminApp() {
  const [phase, setPhase] = useState<Phase>({ name: 'loading' });

  const refresh = async () => {
    if (!adminToken.get()) return setPhase({ name: 'login' });
    try {
      const me = await call<Me>('GET', '/platform/auth/me');
      if (!me.mfaVerified) setPhase({ name: 'mfa', enrolled: me.mfaEnrolled });
      else if (me.mustChangePassword) setPhase({ name: 'password' });
      else setPhase({ name: 'ready', me });
    } catch {
      adminToken.clear();
      setPhase({ name: 'login' });
    }
  };
  useEffect(() => {
    void refresh();
  }, []);

  const logout = async () => {
    await call('POST', '/platform/auth/logout').catch(() => undefined);
    adminToken.clear();
    setPhase({ name: 'login' });
  };

  if (phase.name === 'loading') return <div className="p-8 text-slate-500">Chargement…</div>;
  if (phase.name === 'ready') return <Dashboard me={phase.me} onLogout={() => void logout()} />;
  return (
    <div className="grid min-h-dvh place-items-center bg-slate-100 p-3">
      <div className="w-full max-w-sm space-y-4 rounded-lg bg-white p-5 shadow-xl ring-1 ring-slate-200 sm:p-7">
        <div>
          <div className="text-xs font-semibold uppercase tracking-wide text-pharvo-700">
            Administration PHARVO
          </div>
          <p className="mt-1 text-sm text-slate-600">
            Réservé à l’équipe PHARVO. Les officines se connectent sur la page habituelle.
          </p>
        </div>
        {phase.name === 'login' && <AdminLogin onDone={() => void refresh()} />}
        {phase.name === 'mfa' && (
          <AdminMfa
            enrolled={phase.enrolled}
            onDone={() => void refresh()}
            onCancel={() => void logout()}
          />
        )}
        {phase.name === 'password' && <AdminPassword onDone={() => void refresh()} />}
      </div>
    </div>
  );
}

function AdminLogin({ onDone }: { onDone: () => void }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const { busy, error, run } = useAction();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      const r = await call<{ token: string }>('POST', '/platform/auth/login', { email, password });
      adminToken.set(r.token);
      onDone();
    });
  };
  return (
    <form onSubmit={submit} className="space-y-4">
      <h1 className="text-xl font-semibold">Connexion</h1>
      <Field label="E-mail">
        <input
          type="email"
          autoComplete="username"
          className={inputClass}
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />
      </Field>
      <Field label="Mot de passe">
        <input
          type="password"
          autoComplete="current-password"
          className={inputClass}
          required
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
      </Field>
      <ErrorBox error={error} />
      <Button type="submit" className="w-full py-2" disabled={busy}>
        Se connecter
      </Button>
    </form>
  );
}

function AdminMfa({
  enrolled,
  onDone,
  onCancel,
}: {
  enrolled: boolean;
  onDone: () => void;
  onCancel: () => void;
}) {
  const [qr, setQr] = useState<{ img: string; secret: string } | null>(null);
  const [code, setCode] = useState('');
  const { busy, error, run } = useAction();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      await call('POST', '/platform/auth/mfa/verify', { code });
      onDone();
    });
  };
  return (
    <form onSubmit={submit} className="space-y-4">
      <h1 className="text-xl font-semibold">Double authentification</h1>
      {!enrolled && !qr && (
        <>
          <p className="text-sm text-slate-600">
            Première connexion : enregistrez PHARVO dans une application d’authentification (Google
            Authenticator, Microsoft Authenticator…).
          </p>
          <Button
            className="w-full"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                const s = await call<{ secret: string; uri: string }>(
                  'POST',
                  '/platform/auth/mfa/setup',
                );
                setQr({
                  img: await QRCode.toDataURL(s.uri, { margin: 1, width: 200 }),
                  secret: s.secret,
                });
              })
            }
          >
            Afficher le code QR
          </Button>
        </>
      )}
      {qr && (
        <div className="space-y-2 text-center">
          <img
            src={qr.img}
            alt="Code QR de double authentification"
            className="mx-auto h-48 w-48"
          />
          <p className="break-all text-xs text-slate-500">Clé manuelle : {qr.secret}</p>
        </div>
      )}
      {(enrolled || qr) && (
        <Field label="Code à 6 chiffres">
          <input
            className={inputClass}
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="[0-9]{6}"
            required
            value={code}
            onChange={(e) => setCode(e.target.value.trim())}
          />
        </Field>
      )}
      <ErrorBox error={error} />
      <div className="flex gap-2">
        <Button variant="secondary" className="flex-1" onClick={onCancel}>
          Annuler
        </Button>
        {(enrolled || qr) && (
          <Button type="submit" className="flex-1" disabled={busy || code.length !== 6}>
            Valider
          </Button>
        )}
      </div>
    </form>
  );
}

function AdminPassword({ onDone }: { onDone: () => void }) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const { busy, error, setError, run } = useAction();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (next !== confirm) return setError('Les deux nouveaux mots de passe sont différents');
    void run(async () => {
      await call('POST', '/platform/auth/password', { current, next });
      onDone();
    });
  };
  return (
    <form onSubmit={submit} className="space-y-4">
      <h1 className="text-xl font-semibold">Nouveau mot de passe</h1>
      <p className="text-sm text-slate-600">
        Remplacez le mot de passe provisoire par un mot de passe connu de vous seule (10 caractères
        minimum).
      </p>
      <Field label="Mot de passe provisoire">
        <input
          type="password"
          autoComplete="current-password"
          className={inputClass}
          required
          value={current}
          onChange={(e) => setCurrent(e.target.value)}
        />
      </Field>
      <Field label="Nouveau mot de passe">
        <input
          type="password"
          autoComplete="new-password"
          className={inputClass}
          required
          minLength={10}
          value={next}
          onChange={(e) => setNext(e.target.value)}
        />
      </Field>
      <Field label="Confirmer">
        <input
          type="password"
          autoComplete="new-password"
          className={inputClass}
          required
          value={confirm}
          onChange={(e) => setConfirm(e.target.value)}
        />
      </Field>
      <ErrorBox error={error} />
      <Button type="submit" className="w-full py-2" disabled={busy}>
        Enregistrer
      </Button>
    </form>
  );
}

// --- Tableau de bord --------------------------------------------------------------------------

function Dashboard({ me, onLogout }: { me: Me; onLogout: () => void }) {
  const [tab, setTab] = useState<'signups' | 'tenants' | 'contacts'>('signups');
  return (
    <div className="min-h-dvh bg-slate-50">
      <header className="flex flex-wrap items-center gap-3 bg-slate-900 px-4 py-3 text-white">
        <img src="/logo.png" alt="" className="h-8 w-8 rounded" />
        <span className="font-semibold">Administration PHARVO</span>
        <span className="ml-auto truncate text-sm opacity-80">{me.fullName}</span>
        <Button variant="secondary" onClick={onLogout}>
          Déconnexion
        </Button>
      </header>
      <nav
        className="flex gap-1 overflow-x-auto border-b border-slate-200 bg-white px-3"
        aria-label="Sections"
      >
        {(
          [
            ['signups', 'Demandes d’inscription'],
            ['tenants', 'Officines et abonnements'],
            ['contacts', 'Coordonnées publiques'],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            aria-current={tab === id ? 'page' : undefined}
            onClick={() => setTab(id)}
            className={`border-b-2 px-3 py-3 text-sm font-medium ${
              tab === id
                ? 'border-pharvo-600 text-pharvo-700'
                : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
          >
            {label}
          </button>
        ))}
      </nav>
      <main className="mx-auto max-w-5xl p-3 sm:p-6">
        {tab === 'signups' ? <Signups /> : tab === 'tenants' ? <Tenants /> : <Contacts />}
      </main>
    </div>
  );
}

const SIGNUP_TONES = {
  pending: 'amber',
  in_review: 'teal',
  info_requested: 'amber',
  approved: 'green',
  rejected: 'red',
} as const;

function Signups() {
  const [status, setStatus] = useState<SignupStatus | ''>('pending');
  const { data, error, reload } = useResource(
    () => call<Signup[]>('GET', `/platform/signups${status ? `?status=${status}` : ''}`),
    [status],
  );
  const [open, setOpen] = useState<{
    signup: Signup;
    kind: SignupAction | 'resend' | 'history';
  } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const send = async (s: Signup, path: string, reason?: string) => {
    const r = await call<{ emailSent: boolean }>(
      'POST',
      `/platform/signups/${s.id}/${path}`,
      reason ? { reason } : {},
    );
    if (path !== 'review') {
      setNotice(
        r.emailSent
          ? `E-mail envoyé à ${s.email}.`
          : `Décision enregistrée, mais l’e-mail à ${s.email} n’est pas parti : appelez le ${s.phone}.`,
      );
    }
    setOpen(null);
    reload();
  };
  const take = useAction();

  return (
    <>
      <PageHeader
        title="Demandes d’inscription"
        subtitle="Vérifiez chaque officine (appel au titulaire, autorisation d’exercer) avant de valider. La validation envoie au responsable un lien d’activation ; l’officine est créée et l’essai démarre quand il l’utilise."
      />
      <div className="mb-4 flex flex-wrap gap-2">
        {(
          [
            ['pending', 'Nouvelles'],
            ['in_review', 'En vérification'],
            ['info_requested', 'Infos demandées'],
            ['approved', 'Validées'],
            ['rejected', 'Refusées'],
            ['', 'Toutes'],
          ] as const
        ).map(([v, label]) => (
          <Button
            key={label}
            variant={status === v ? 'primary' : 'secondary'}
            onClick={() => setStatus(v)}
          >
            {label}
          </Button>
        ))}
      </div>
      <ErrorBox error={error ?? take.error} />
      {notice && (
        <div className="mb-4" role="status">
          <Notice>{notice}</Notice>
        </div>
      )}
      {data && data.length === 0 && (
        <p className="rounded-lg bg-white p-8 text-center text-slate-500 ring-1 ring-slate-200">
          Aucune demande.
        </p>
      )}
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        {data?.map((s) => (
          <Card key={s.id} className="space-y-2 p-4">
            <div className="flex flex-wrap items-start justify-between gap-x-2 gap-y-1">
              <div className="min-w-0">
                <div className="font-semibold break-words">{s.pharmacyName}</div>
                <div className="text-sm text-slate-500">
                  {s.city}
                  {s.address ? ` · ${s.address}` : ''}
                </div>
              </div>
              <div className="shrink-0">
                <Badge tone={SIGNUP_TONES[s.status]}>{SIGNUP_STATUS_LABELS[s.status]}</Badge>
              </div>
            </div>
            <dl className="grid grid-cols-[7rem_minmax(0,1fr)] gap-x-2 [&>dd]:break-words gap-y-1 text-sm">
              <dt className="text-slate-500">Titulaire</dt>
              <dd>{s.ownerFullName}</dd>
              <dt className="text-slate-500">Téléphone</dt>
              <dd>
                <a className="text-pharvo-700 underline" href={`tel:${s.phone.replace(/\s/g, '')}`}>
                  {s.phone}
                </a>
              </dd>
              <dt className="text-slate-500">E-mail</dt>
              <dd className="break-all">
                <a className="text-pharvo-700 underline" href={`mailto:${s.email}`}>
                  {s.email}
                </a>
              </dd>
              <dt className="text-slate-500">Autorisation</dt>
              <dd>{s.licenseNumber ?? 'Non demandée (ancienne demande)'}</dd>
              <dt className="text-slate-500">Forfait</dt>
              <dd>{PLAN_LABELS[s.plan]}</dd>
              <dt className="text-slate-500">Reçue le</dt>
              <dd>{formatDate(s.createdAt)}</dd>
              {s.decidedAt && (
                <>
                  <dt className="text-slate-500">Décision</dt>
                  <dd>
                    {formatDate(s.decidedAt)} par {s.decidedByName}
                  </dd>
                </>
              )}
              {s.decisionReason && (
                <>
                  <dt className="text-slate-500">
                    {s.status === 'info_requested' ? 'Demandé' : 'Motif'}
                  </dt>
                  <dd>{s.decisionReason}</dd>
                </>
              )}
              {s.status === 'approved' && (
                <>
                  <dt className="text-slate-500">Compte</dt>
                  <dd>
                    {s.activatedAt ? `Activé le ${formatDate(s.activatedAt)}` : 'Pas encore activé'}
                  </dd>
                </>
              )}
            </dl>
            {s.message && (
              <p className="rounded bg-slate-50 p-2 text-sm text-slate-700">{s.message}</p>
            )}
            <div className="flex flex-wrap gap-2 pt-1">
              {signupActionAllowed('approve', s.status) && (
                <Button onClick={() => setOpen({ signup: s, kind: 'approve' })}>Valider</Button>
              )}
              {signupActionAllowed('review', s.status) && (
                <Button
                  variant="secondary"
                  disabled={take.busy}
                  onClick={() => void take.run(() => send(s, 'review'))}
                >
                  Prendre en charge
                </Button>
              )}
              {signupActionAllowed('request_info', s.status) && (
                <Button
                  variant="secondary"
                  onClick={() => setOpen({ signup: s, kind: 'request_info' })}
                >
                  Demander une information
                </Button>
              )}
              {signupActionAllowed('reject', s.status) && (
                <Button variant="secondary" onClick={() => setOpen({ signup: s, kind: 'reject' })}>
                  Refuser
                </Button>
              )}
              {s.status === 'approved' && !s.activatedAt && (
                <Button variant="secondary" onClick={() => setOpen({ signup: s, kind: 'resend' })}>
                  Renvoyer le lien
                </Button>
              )}
              <Button variant="ghost" onClick={() => setOpen({ signup: s, kind: 'history' })}>
                Historique
              </Button>
            </div>
          </Card>
        ))}
      </div>
      {(open?.kind === 'approve' || open?.kind === 'resend') && (
        <SendLinkModal
          signup={open.signup}
          resend={open.kind === 'resend'}
          onClose={() => setOpen(null)}
          onConfirm={() =>
            send(open.signup, open.kind === 'resend' ? 'activation-link' : 'approve')
          }
        />
      )}
      {open?.kind === 'request_info' && (
        <ReasonModal
          title={`Information à demander à ${open.signup.pharmacyName}`}
          description="Ce texte est envoyé tel quel au demandeur par e-mail et reste dans l’historique."
          confirmLabel="Envoyer la demande"
          onClose={() => setOpen(null)}
          onConfirm={(reason) => send(open.signup, 'request-info', reason)}
        />
      )}
      {open?.kind === 'reject' && (
        <ReasonModal
          title={`Refuser la demande de ${open.signup.pharmacyName}`}
          description="Ce motif est envoyé tel quel au demandeur par e-mail et reste dans l’historique."
          confirmLabel="Refuser"
          danger
          onClose={() => setOpen(null)}
          onConfirm={(reason) => send(open.signup, 'reject', reason)}
        />
      )}
      {open?.kind === 'history' && (
        <SignupHistoryModal signup={open.signup} onClose={() => setOpen(null)} />
      )}
    </>
  );
}

function SendLinkModal({
  signup,
  resend,
  onClose,
  onConfirm,
}: {
  signup: Signup;
  resend: boolean;
  onClose: () => void;
  onConfirm: () => Promise<void>;
}) {
  const { busy, error, run } = useAction();
  return (
    <Modal
      title={resend ? `Nouveau lien pour ${signup.pharmacyName}` : `Valider ${signup.pharmacyName}`}
      onClose={onClose}
    >
      <p className="text-sm text-slate-600">
        Un lien d’activation valable 48 heures est envoyé à{' '}
        <strong className="break-all">{signup.email}</strong>.{' '}
        {resend
          ? 'Le lien précédent ne marchera plus.'
          : `${signup.ownerFullName} choisit son mot de passe : l’officine est alors créée et l’essai gratuit démarre.`}
      </p>
      <ErrorBox error={error} />
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onClose} disabled={busy}>
          Annuler
        </Button>
        <Button disabled={busy} onClick={() => void run(onConfirm)}>
          {busy ? 'Envoi…' : resend ? 'Envoyer un nouveau lien' : 'Valider et envoyer le lien'}
        </Button>
      </div>
    </Modal>
  );
}

const SIGNUP_EVENTS: Record<string, string> = {
  'signup.submitted': 'Demande reçue',
  'signup.in_review': 'Prise en charge',
  'signup.info_requested': 'Information demandée',
  'signup.approved': 'Validée, lien d’activation créé',
  'signup.link_resent': 'Nouveau lien d’activation',
  'signup.rejected': 'Refusée',
  'signup.activated': 'Compte activé par le responsable',
};

function SignupHistoryModal({ signup, onClose }: { signup: Signup; onClose: () => void }) {
  const { data, error } = useResource(() =>
    call<{ event: string; reason: string | null; createdAt: string; adminName: string | null }[]>(
      'GET',
      `/platform/signups/${signup.id}/history`,
    ),
  );
  return (
    <Modal title={`Historique — ${signup.pharmacyName}`} onClose={onClose} wide>
      <ErrorBox error={error} />
      {data?.length === 0 && <p className="text-sm text-slate-500">Aucun événement.</p>}
      <ul className="divide-y divide-slate-100 text-sm">
        {data?.map((e, i) => (
          <li key={i} className="py-2">
            <div className="font-medium">{SIGNUP_EVENTS[e.event] ?? e.event}</div>
            <div className="text-slate-500">
              {formatDate(e.createdAt)}
              {e.adminName ? ` · ${e.adminName}` : ''}
            </div>
            {e.reason && <div className="text-slate-600">{e.reason}</div>}
          </li>
        ))}
      </ul>
    </Modal>
  );
}

function accessBadge(t: TenantRow) {
  if (!t.subscription) return <Badge tone="slate">Pilote (sans abonnement)</Badge>;
  const r = t.subscription.access.reason;
  return (
    <Badge tone={r === 'paid' ? 'green' : r === 'trial' ? 'teal' : 'red'}>{ACCESS_LABELS[r]}</Badge>
  );
}

type TenantAction = 'extend' | 'activate' | 'suspend' | 'resume' | 'history';

function Tenants() {
  const { data, error, reload } = useResource(() => call<TenantRow[]>('GET', '/platform/tenants'));
  const [action, setAction] = useState<{ tenant: TenantRow; kind: TenantAction } | null>(null);
  const close = () => {
    setAction(null);
    reload();
  };
  const post = (tenant: TenantRow, body: unknown) =>
    call('POST', `/platform/tenants/${tenant.id}/subscription`, body);

  return (
    <>
      <PageHeader
        title="Officines et abonnements"
        subtitle="À la fin de l’essai ou d’une période payée, l’accès de l’officine est bloqué jusqu’à l’enregistrement d’un paiement. Paiement en ligne : pas encore disponible ; les paiements reçus se saisissent ici."
      />
      <ErrorBox error={error} />
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        {data?.map((t) => (
          <Card key={t.id} className="space-y-2 p-4">
            <div className="flex flex-wrap items-start justify-between gap-x-2 gap-y-1">
              <div className="min-w-0">
                <div className="font-semibold break-words">{t.name}</div>
                <div className="text-sm text-slate-500">
                  {t.ownerName ?? '—'} {t.ownerLogin ? `(${t.ownerLogin})` : ''}
                </div>
              </div>
              <div className="shrink-0">{accessBadge(t)}</div>
            </div>
            <dl className="grid grid-cols-[8rem_minmax(0,1fr)] gap-x-2 [&>dd]:break-words gap-y-1 text-sm">
              {t.subscription && (
                <>
                  <dt className="text-slate-500">Forfait</dt>
                  <dd>{PLAN_LABELS[t.subscription.plan]}</dd>
                  {t.subscription.status === 'trial' && (
                    <>
                      <dt className="text-slate-500">Fin d’essai</dt>
                      <dd>{formatDate(t.subscription.trialEndsAt)}</dd>
                    </>
                  )}
                  {t.subscription.paidUntil && (
                    <>
                      <dt className="text-slate-500">Payé jusqu’au</dt>
                      <dd>{t.subscription.paidUntil.split('-').reverse().join('/')}</dd>
                    </>
                  )}
                </>
              )}
              <dt className="text-slate-500">Postes actifs</dt>
              <dd>{t.activeDevices}</dd>
              <dt className="text-slate-500">Dernière activité</dt>
              <dd>{t.lastActivityAt ? formatDate(t.lastActivityAt) : 'Jamais'}</dd>
              <dt className="text-slate-500">Créée le</dt>
              <dd>{formatDate(t.createdAt)}</dd>
            </dl>
            <div className="flex flex-wrap gap-2 pt-1">
              <Button onClick={() => setAction({ tenant: t, kind: 'activate' })}>
                Enregistrer un paiement
              </Button>
              {t.subscription?.status === 'trial' && (
                <Button
                  variant="secondary"
                  onClick={() => setAction({ tenant: t, kind: 'extend' })}
                >
                  Prolonger l’essai
                </Button>
              )}
              {t.subscription && t.subscription.status !== 'suspended' && (
                <Button
                  variant="secondary"
                  onClick={() => setAction({ tenant: t, kind: 'suspend' })}
                >
                  Suspendre
                </Button>
              )}
              {t.subscription?.status === 'suspended' && (
                <Button
                  variant="secondary"
                  onClick={() => setAction({ tenant: t, kind: 'resume' })}
                >
                  Rétablir
                </Button>
              )}
              <Button variant="ghost" onClick={() => setAction({ tenant: t, kind: 'history' })}>
                Historique
              </Button>
            </div>
          </Card>
        ))}
      </div>

      {action?.kind === 'activate' && (
        <ActivateModal
          tenant={action.tenant}
          onClose={close}
          onSubmit={(b) => post(action.tenant, b)}
        />
      )}
      {action?.kind === 'extend' && (
        <ExtendModal
          tenant={action.tenant}
          onClose={close}
          onSubmit={(b) => post(action.tenant, b)}
        />
      )}
      {(action?.kind === 'suspend' || action?.kind === 'resume') && (
        <ReasonModal
          title={`${action.kind === 'suspend' ? 'Suspendre' : 'Rétablir'} ${action.tenant.name}`}
          description={
            action.kind === 'suspend'
              ? 'Plus aucun compte de cette officine ne pourra se connecter jusqu’au rétablissement.'
              : 'L’officine retrouve son accès selon son essai ou sa période payée.'
          }
          confirmLabel={action.kind === 'suspend' ? 'Suspendre' : 'Rétablir'}
          danger={action.kind === 'suspend'}
          onClose={() => setAction(null)}
          onConfirm={async (reason) => {
            await post(action.tenant, { action: action.kind, reason });
            close();
          }}
        />
      )}
      {action?.kind === 'history' && (
        <HistoryModal tenant={action.tenant} onClose={() => setAction(null)} />
      )}
    </>
  );
}

function ActivateModal({
  tenant,
  onClose,
  onSubmit,
}: {
  tenant: TenantRow;
  onClose: () => void;
  onSubmit: (body: unknown) => Promise<unknown>;
}) {
  const [plan, setPlan] = useState<PlanKey>(tenant.subscription?.plan ?? 'dispensation');
  const [paidUntil, setPaidUntil] = useState('');
  const [paymentRef, setPaymentRef] = useState('');
  const [amount, setAmount] = useState('');
  const { busy, error, run } = useAction();
  return (
    <Modal title={`Paiement reçu — ${tenant.name}`} onClose={onClose}>
      <p className="text-sm text-slate-600">
        Saisissez un paiement réellement reçu (Wave, Orange Money, virement, espèces). L’accès est
        ouvert jusqu’à la date indiquée incluse.
      </p>
      <Field label="Forfait">
        <select
          className={inputClass}
          value={plan}
          onChange={(e) => setPlan(e.target.value as PlanKey)}
        >
          {PLAN_KEYS.map((p) => (
            <option key={p} value={p}>
              {PLAN_LABELS[p]}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Accès payé jusqu’au">
        <input
          type="date"
          className={inputClass}
          value={paidUntil}
          onChange={(e) => setPaidUntil(e.target.value)}
        />
      </Field>
      <Field label="Montant reçu (F CFA)">
        <input
          inputMode="numeric"
          className={inputClass}
          value={amount}
          onChange={(e) => setAmount(e.target.value.replace(/\D/g, ''))}
        />
      </Field>
      <Field label="Référence du paiement" hint="Ex. référence Wave, n° de virement, reçu.">
        <input
          className={inputClass}
          value={paymentRef}
          onChange={(e) => setPaymentRef(e.target.value)}
        />
      </Field>
      <ErrorBox error={error} />
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onClose}>
          Annuler
        </Button>
        <Button
          disabled={busy || !paidUntil || !paymentRef.trim() || amount === ''}
          onClick={() =>
            void run(async () => {
              await onSubmit({
                action: 'activate',
                plan,
                paidUntil,
                paymentRef,
                amountXof: Number(amount),
              });
              onClose();
            })
          }
        >
          Enregistrer
        </Button>
      </div>
    </Modal>
  );
}

function ExtendModal({
  tenant,
  onClose,
  onSubmit,
}: {
  tenant: TenantRow;
  onClose: () => void;
  onSubmit: (body: unknown) => Promise<unknown>;
}) {
  const [days, setDays] = useState('7');
  const [reason, setReason] = useState('');
  const { busy, error, run } = useAction();
  return (
    <Modal title={`Prolonger l’essai — ${tenant.name}`} onClose={onClose}>
      <Field label="Nombre de jours (1 à 60)">
        <input
          inputMode="numeric"
          className={inputClass}
          value={days}
          onChange={(e) => setDays(e.target.value.replace(/\D/g, ''))}
        />
      </Field>
      <Field label="Motif">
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
        <Button
          disabled={busy || !days || reason.trim().length < 3}
          onClick={() =>
            void run(async () => {
              await onSubmit({ action: 'extend_trial', days: Number(days), reason });
              onClose();
            })
          }
        >
          Prolonger
        </Button>
      </div>
    </Modal>
  );
}

const EVENT_LABELS: Record<string, string> = {
  'trial.started': 'Essai démarré',
  'subscription.extend_trial': 'Essai prolongé',
  'subscription.activate': 'Paiement enregistré',
  'subscription.suspend': 'Suspension',
  'subscription.resume': 'Rétablissement',
};

function HistoryModal({ tenant, onClose }: { tenant: TenantRow; onClose: () => void }) {
  const { data, error } = useResource(() =>
    call<
      {
        event: string;
        detail: Record<string, unknown>;
        createdAt: string;
        adminName: string | null;
      }[]
    >('GET', `/platform/tenants/${tenant.id}/subscription-events`),
  );
  return (
    <Modal title={`Historique — ${tenant.name}`} onClose={onClose} wide>
      <ErrorBox error={error} />
      {data?.length === 0 && <p className="text-sm text-slate-500">Aucun événement.</p>}
      <ul className="divide-y divide-slate-100 text-sm">
        {data?.map((e, i) => (
          <li key={i} className="py-2">
            <div className="font-medium">{EVENT_LABELS[e.event] ?? e.event}</div>
            <div className="text-slate-500">
              {formatDate(e.createdAt)} · {e.adminName ?? 'Système'}
            </div>
            <div className="text-slate-600">
              {Object.entries(e.detail)
                .map(([k, v]) => `${k} : ${String(v)}`)
                .join(' · ')}
            </div>
          </li>
        ))}
      </ul>
    </Modal>
  );
}

// --- Coordonnées publiques (site vitrine, page À propos, bouton WhatsApp) ---------------------

const CONTACT_FIELDS: {
  key: Exclude<keyof PublicContactsView, 'configured' | 'updatedAt' | 'whatsappButton'>;
  label: string;
  hint?: string;
  long?: boolean;
}[] = [
  { key: 'phone', label: 'Téléphone', hint: 'Format affiché tel quel, ex. +221 77 000 00 00.' },
  {
    key: 'whatsappNumber',
    label: 'Numéro WhatsApp',
    hint: 'Format international, ex. 221770000000. Permet le message pré-rempli.',
  },
  {
    key: 'whatsappUrl',
    label: 'Lien WhatsApp Business (facultatif)',
    hint: 'Utilisé seulement si aucun numéro n’est renseigné.',
  },
  {
    key: 'whatsappMessage',
    label: 'Message WhatsApp pré-rempli',
    long: true,
  },
  { key: 'email', label: 'Adresse e-mail' },
  { key: 'address', label: 'Adresse ou localisation', hint: 'Ex. Saint-Louis, Sénégal.' },
  { key: 'website', label: 'Site internet', hint: 'Adresse en https://' },
  { key: 'facebook', label: 'Facebook', hint: 'Adresse en https://' },
  { key: 'instagram', label: 'Instagram', hint: 'Adresse en https://' },
  { key: 'linkedin', label: 'LinkedIn', hint: 'Adresse en https://' },
  { key: 'youtube', label: 'YouTube', hint: 'Adresse en https://' },
  { key: 'tiktok', label: 'TikTok', hint: 'Adresse en https://' },
];

function Contacts() {
  const { data, error, reload } = useResource(() =>
    call<PublicContactsView>('GET', '/platform/contacts'),
  );
  return (
    <>
      <PageHeader
        title="Coordonnées publiques"
        subtitle="Affichées sur le site PHARVO (page À propos, support, bouton WhatsApp) et sur les écrans publics du back-office. Un champ vide n’est pas affiché. Chaque modification est tracée."
      />
      <ErrorBox error={error} />
      {data && <ContactsForm initial={data} onSaved={reload} />}
    </>
  );
}

function ContactsForm({ initial, onSaved }: { initial: PublicContactsView; onSaved: () => void }) {
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(CONTACT_FIELDS.map((f) => [f.key, initial[f.key] ?? ''])),
  );
  const [button, setButton] = useState(initial.whatsappButton);
  const [saved, setSaved] = useState(false);
  const { busy, error, run } = useAction();
  const preview = whatsappLink({
    whatsappNumber: values.whatsappNumber?.replace(/[\s+().-]/g, '') || null,
    whatsappUrl: values.whatsappUrl || null,
    whatsappMessage: values.whatsappMessage || null,
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setSaved(false);
    const body = {
      ...Object.fromEntries(CONTACT_FIELDS.map((f) => [f.key, values[f.key]?.trim() || null])),
      whatsappButton: button,
    };
    void run(() => call('POST', '/platform/contacts', body)).then((ok) => {
      if (ok) {
        setSaved(true);
        onSaved();
      }
    });
  };

  return (
    <Card className="p-4 sm:p-6">
      <form className="space-y-4" onSubmit={submit}>
        {!initial.configured && (
          <Notice>
            Aucune coordonnée enregistrée ici pour l’instant : le site affiche les coordonnées
            validées par défaut, préremplies ci-dessous. Enregistrez pour les prendre en main.
          </Notice>
        )}
        <div className="grid gap-4 sm:grid-cols-2">
          {CONTACT_FIELDS.map((f) => (
            <div key={f.key} className={f.long ? 'sm:col-span-2' : ''}>
              <Field label={f.label} hint={f.hint}>
                {f.long ? (
                  <textarea
                    className={inputClass}
                    rows={2}
                    maxLength={300}
                    value={values[f.key]}
                    onChange={(e) => setValues((v) => ({ ...v, [f.key]: e.target.value }))}
                  />
                ) : (
                  <input
                    className={inputClass}
                    value={values[f.key]}
                    onChange={(e) => setValues((v) => ({ ...v, [f.key]: e.target.value }))}
                  />
                )}
              </Field>
            </div>
          ))}
        </div>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={button} onChange={(e) => setButton(e.target.checked)} />
          Afficher le bouton WhatsApp flottant sur le site et les écrans publics
        </label>
        <p className="text-xs text-slate-500">
          {preview ? (
            <>
              Le bouton ouvrira :{' '}
              <a
                href={preview}
                target="_blank"
                rel="noopener noreferrer"
                className="break-all underline"
              >
                {preview}
              </a>
            </>
          ) : (
            'Sans numéro ni lien WhatsApp, le bouton n’est pas affiché.'
          )}
        </p>
        <ErrorBox error={error} />
        {saved && (
          <Notice>
            Coordonnées enregistrées : elles s’affichent dès le prochain chargement du site.
          </Notice>
        )}
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs text-slate-500">
            {initial.updatedAt ? `Dernière modification : ${formatDate(initial.updatedAt)}` : ''}
          </span>
          <Button type="submit" disabled={busy}>
            Enregistrer
          </Button>
        </div>
      </form>
    </Card>
  );
}
