import {
  ACTION_LABELS,
  MODULE_LABELS,
  type PermissionAction,
  type PermissionModule,
  type Shift,
} from '@pharvo/domain';
import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { ApiError, post } from './api';
import { LOCK_AFTER_MS, openSession, recentCashiers, type Cashier } from './cashier';
import {
  CashSummary,
  HandoverDialog,
  HandoverSummary,
  type Handover,
  ClosedSummary,
  CloseCashSession,
  OpenCashSession,
  type CashSession,
} from './Cash';
import { deviceStore } from './device';
import { cachedGet, isNetworkError, refreshCatalog } from './offline/cache';
import { offlineLogin } from './offline/credentials';
import { useOutbox } from './offline/outbox';
import { Button, ErrorBox, inputClass, Panel, PinPad, useAction } from './ui';
import { RepaymentDialog } from './Customers';
import { RelayReminder } from './Relay';
import { ReversalDialog } from './Reversal';
import { SaleScreen } from './Sale';
import { CashMovementDialog } from './CashMovement';
import { PaymentCorrectionDialog } from './PaymentCorrection';

/**
 * Première ouverture : le titulaire ajoute ce poste de caisse avec son e-mail et son mot de
 * passe (et son code à 6 chiffres, si le serveur l'exige). Les codes d'un poste préparé à l'avance restent possibles.
 */
export function DeviceSetup({ onDone }: { onDone: () => void }) {
  const [withCodes, setWithCodes] = useState(false);
  return withCodes ? (
    <DeviceCodesForm onDone={onDone} onBack={() => setWithCodes(false)} />
  ) : (
    <OwnerEnrollForm onDone={onDone} onUseCodes={() => setWithCodes(true)} />
  );
}

function OwnerEnrollForm({ onDone, onUseCodes }: { onDone: () => void; onUseCodes: () => void }) {
  const [login, setLogin] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [codeAsked, setCodeAsked] = useState(false);
  const [name, setName] = useState('Caisse 1');
  const { busy, error, run } = useAction();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      try {
        const r = await post<{ device: { id: string }; secret: string }>('/auth/enroll-device', {
          login: login.trim(),
          password,
          ...(codeAsked ? { code } : {}),
          deviceName: name.trim(),
          kind: 'pos',
        });
        deviceStore.set({ id: r.device.id, secret: r.secret });
        onDone();
      } catch (err) {
        if (err instanceof ApiError && err.code === 'mfa_code_required') setCodeAsked(true);
        throw err;
      }
    });
  };
  const field = (label: string, input: ReactNode, hint?: string) => (
    <label className="block">
      <span className="mb-1 block text-sm font-medium text-slate-700">{label}</span>
      {input}
      {hint && <span className="mt-1 block text-xs text-slate-500">{hint}</span>}
    </label>
  );
  return (
    <Panel
      title="Ajouter ce poste de caisse"
      subtitle="À faire une seule fois. Le titulaire se connecte avec son e-mail et son mot de passe : la caisse est alors ajoutée à la pharmacie. Ensuite, chaque caissier se connecte avec son propre identifiant."
    >
      <form onSubmit={submit} className="space-y-4">
        {field(
          'E-mail du titulaire',
          <input
            className={inputClass}
            value={login}
            onChange={(e) => setLogin(e.target.value)}
            autoCapitalize="none"
            autoComplete="username"
            required
            autoFocus
          />,
          'Pas encore d’e-mail sur votre compte ? Saisissez votre identifiant.',
        )}
        {field(
          'Mot de passe',
          <input
            className={inputClass}
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="Votre mot de passe"
            autoComplete="current-password"
            required
          />,
        )}
        {codeAsked &&
          field(
            'Code à 6 chiffres',
            <input
              className={`${inputClass} font-mono tracking-[0.3em]`}
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
              placeholder="123456"
              required
            />,
            "Affiché dans votre application d'authentification.",
          )}
        {field(
          'Nom de cette caisse',
          <input
            className={inputClass}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="ex. Caisse 1"
            required
          />,
        )}
        <ErrorBox error={error} />
        <Button
          type="submit"
          className="w-full"
          disabled={
            busy ||
            !login.trim() ||
            !password ||
            (codeAsked && code.length !== 6) ||
            name.trim().length < 2
          }
        >
          {busy ? 'Ajout en cours…' : 'Ajouter ce poste de caisse'}
        </Button>
        <button
          type="button"
          onClick={onUseCodes}
          className="text-xs font-medium text-pharvo-700 underline"
        >
          J'ai reçu les codes d'un poste préparé à l'avance
        </button>
      </form>
    </Panel>
  );
}

function DeviceCodesForm({ onDone, onBack }: { onDone: () => void; onBack: () => void }) {
  const [id, setId] = useState('');
  const [secret, setSecret] = useState('');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    deviceStore.set({ id: id.trim(), secret: secret.trim() });
    onDone();
  };
  return (
    <Panel
      title="Saisir les codes du poste de caisse"
      subtitle="Le titulaire enregistre le poste dans le back-office (menu Postes, type « Poste de caisse ») et vous communique son identifiant et son secret. Ce ne sont ni un nom ni un e-mail, mais deux codes, à saisir une seule fois."
    >
      <form onSubmit={submit} className="space-y-4">
        <label className="block">
          <span className="mb-1 block text-sm font-medium text-slate-700">
            Identifiant du poste
          </span>
          <input
            className={inputClass}
            value={id}
            onChange={(e) => setId(e.target.value)}
            placeholder="ex. 3f2a9c1e-7b4d-4e8a-9f10-2c6d8e4b1a57"
            autoComplete="off"
            spellCheck={false}
            required
            autoFocus
          />
        </label>
        <label className="block">
          <span className="mb-1 block text-sm font-medium text-slate-700">Secret du poste</span>
          <input
            className={inputClass}
            type="password"
            value={secret}
            onChange={(e) => setSecret(e.target.value)}
            placeholder="Code secret de 43 caractères"
            autoComplete="off"
            required
          />
        </label>
        <Button type="submit" className="w-full" disabled={!id.trim() || !secret.trim()}>
          Enregistrer le poste
        </Button>
        <button
          type="button"
          onClick={onBack}
          className="text-xs font-medium text-pharvo-700 underline"
        >
          ← Ajouter plutôt avec le compte du titulaire
        </button>
      </form>
    </Panel>
  );
}

const DEVICE_ERRORS = new Set(['device_not_authorized', 'device_revoked']);

/** Champ PIN masqué, piloté par le pavé numérique et le clavier. */
function PinField({
  pin,
  setPin,
  onSubmit,
  autoFocus = true,
}: {
  pin: string;
  setPin: (v: string) => void;
  onSubmit: () => void;
  /** Faux quand l'identifiant est en cours de saisie : ne pas lui voler le curseur. */
  autoFocus?: boolean;
}) {
  return (
    <>
      <input
        className={`${inputClass} text-center font-mono text-3xl tracking-[0.6em]`}
        type="password"
        inputMode="numeric"
        autoComplete="off"
        aria-label="PIN"
        placeholder="PIN"
        maxLength={6}
        value={pin}
        onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))}
        onKeyDown={(e) => e.key === 'Enter' && pin.length >= 4 && onSubmit()}
        autoFocus={autoFocus}
      />
      <PinPad value={pin} onChange={setPin} />
    </>
  );
}

/**
 * Ouverture de session : chaque caissier se connecte avec son propre compte et son PIN.
 * Le titulaire utilise son mot de passe et son code de double authentification.
 */
export function Login({
  onOpened,
  onResetDevice,
}: {
  onOpened: (c: Cashier, mfaRequired: boolean) => void;
  onResetDevice: () => void;
}) {
  const recent = recentCashiers.list();
  const [mode, setMode] = useState<'pin' | 'password'>('pin');
  const [login, setLogin] = useState('');
  const [chosen, setChosen] = useState<string | null>(null);
  const [secret, setSecret] = useState('');
  const [deviceProblem, setDeviceProblem] = useState(false);
  const { busy, error, setError, run } = useAction();
  const who = chosen ?? login;

  const submit = () =>
    void run(async () => {
      try {
        let r;
        try {
          r = await openSession(mode, who, secret);
        } catch (err) {
          // Sans Internet : code vérifié sur le poste (ADR-0023).
          if (!isNetworkError(err)) throw err;
          const user = await offlineLogin(who, mode, secret);
          onOpened(user, false);
          return;
        }
        if (r.mfa === 'enrollment_required') {
          throw new Error("Activez d'abord la double authentification depuis le back-office.");
        }
        recentCashiers.remember(r.user);
        onOpened(r.user, r.mfa === 'required');
      } catch (err) {
        setSecret('');
        if (err instanceof ApiError && DEVICE_ERRORS.has(err.code)) setDeviceProblem(true);
        if (err instanceof ApiError && err.code === 'pin_not_allowed_on_device')
          throw new Error(
            "Ce poste est enregistré comme back-office : la connexion par PIN n'y est pas permise. Enregistrez un poste de type « Poste de caisse ».",
          );
        throw err;
      }
    });

  return (
    <Panel
      title="Ouvrir une session"
      subtitle="Chaque vente est signée de votre nom : ne vous connectez jamais avec le PIN d'un collègue."
    >
      {mode === 'pin' && recent.length > 0 && !chosen && (
        <div>
          <p className="mb-2 text-sm font-medium text-slate-700">Qui êtes-vous ?</p>
          <div className="grid grid-cols-2 gap-2">
            {recent.map((c) => (
              <button
                key={c.login}
                type="button"
                onClick={() => {
                  setChosen(c.login);
                  setError(null);
                }}
                className="rounded-lg bg-pharvo-50 px-3 py-3 text-left ring-1 ring-pharvo-200 hover:bg-pharvo-200/40"
              >
                <div className="font-semibold text-slate-900">{c.fullName}</div>
                <div className="font-mono text-xs text-slate-500">{c.login}</div>
              </button>
            ))}
          </div>
          <p className="mt-4 text-center text-xs text-slate-500">ou saisissez votre identifiant</p>
        </div>
      )}

      {chosen ? (
        <div className="flex items-center justify-between rounded-lg bg-slate-100 px-4 py-3">
          <div>
            <div className="font-semibold">
              {recent.find((c) => c.login === chosen)?.fullName ?? chosen}
            </div>
            <div className="font-mono text-xs text-slate-500">{chosen}</div>
          </div>
          <Button
            variant="ghost"
            onClick={() => {
              setChosen(null);
              setSecret('');
            }}
          >
            Changer
          </Button>
        </div>
      ) : (
        <input
          className={inputClass}
          placeholder="Identifiant (ex. moussa.fall)"
          aria-label="Identifiant"
          value={login}
          onChange={(e) => setLogin(e.target.value)}
          onKeyDown={(e) =>
            e.key === 'Enter' &&
            document.querySelector<HTMLInputElement>('input[aria-label=PIN]')?.focus()
          }
          autoComplete="username"
          autoFocus={recent.length === 0}
        />
      )}

      {mode === 'pin' ? (
        (chosen || login) && (
          <PinField pin={secret} setPin={setSecret} onSubmit={submit} autoFocus={Boolean(chosen)} />
        )
      ) : (
        <input
          className={inputClass}
          type="password"
          placeholder="Mot de passe"
          aria-label="Mot de passe"
          value={secret}
          onChange={(e) => setSecret(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && secret && submit()}
          autoComplete="current-password"
        />
      )}

      <ErrorBox error={error} />
      <Button
        className="w-full py-3 text-lg"
        disabled={busy || !who.trim() || (mode === 'pin' ? secret.length < 4 : !secret)}
        onClick={submit}
      >
        {busy ? 'Ouverture…' : 'Ouvrir la session'}
      </Button>
      <div className="flex justify-between text-sm">
        <Button
          variant="ghost"
          onClick={() => {
            setMode(mode === 'pin' ? 'password' : 'pin');
            setSecret('');
            setChosen(null);
            setError(null);
          }}
        >
          {mode === 'pin' ? 'Titulaire : mot de passe' : 'Connexion par PIN'}
        </Button>
        {deviceProblem && (
          <Button variant="ghost" onClick={onResetDevice}>
            Ressaisir le poste
          </Button>
        )}
      </div>
    </Panel>
  );
}

export function MfaStep({
  cashier,
  onDone,
  onCancel,
}: {
  cashier: Cashier;
  onDone: () => void;
  onCancel: () => void;
}) {
  const [code, setCode] = useState('');
  const { busy, error, run } = useAction();
  const submit = () =>
    void run(async () => {
      await post('/auth/mfa/verify', { code });
      onDone();
    });
  return (
    <Panel
      title="Code de vérification"
      subtitle={`${cashier.fullName}, saisissez le code de votre application d'authentification.`}
    >
      <PinField pin={code} setPin={setCode} onSubmit={() => code.length === 6 && submit()} />
      <ErrorBox error={error} />
      <Button className="w-full py-3 text-lg" disabled={busy || code.length !== 6} onClick={submit}>
        Vérifier
      </Button>
      <Button variant="ghost" className="w-full" onClick={onCancel}>
        Annuler
      </Button>
    </Panel>
  );
}

/** Poste verrouillé : seul le caissier de la session reprend la main avec son PIN. */
export function Locked({
  cashier,
  onUnlocked,
  onSwitch,
}: {
  cashier: Cashier;
  onUnlocked: (c: Cashier, mfaRequired: boolean) => void;
  onSwitch: () => void;
}) {
  const [secret, setSecret] = useState('');
  const { busy, error, run } = useAction();
  const method = cashier.isOwner ? 'password' : 'pin';
  const submit = () =>
    void run(async () => {
      try {
        try {
          const r = await openSession(method, cashier.login, secret);
          onUnlocked(r.user, r.mfa === 'required');
        } catch (err) {
          if (!isNetworkError(err)) throw err;
          onUnlocked(await offlineLogin(cashier.login, method, secret), false);
        }
      } catch (err) {
        setSecret('');
        throw err;
      }
    });
  return (
    <Panel
      title="Poste verrouillé"
      subtitle={
        <>
          Session de <strong>{cashier.fullName}</strong>. Saisissez votre{' '}
          {cashier.isOwner ? 'mot de passe' : 'PIN'} pour reprendre.
        </>
      }
    >
      {method === 'pin' ? (
        <PinField pin={secret} setPin={setSecret} onSubmit={submit} />
      ) : (
        <input
          className={inputClass}
          type="password"
          aria-label="Mot de passe"
          value={secret}
          onChange={(e) => setSecret(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && secret && submit()}
          autoFocus
        />
      )}
      <ErrorBox error={error} />
      <Button
        className="w-full py-3 text-lg"
        disabled={busy || secret.length < (method === 'pin' ? 4 : 1)}
        onClick={submit}
      >
        Déverrouiller
      </Button>
      <Button variant="secondary" className="w-full" onClick={onSwitch}>
        Changer de caissier
      </Button>
    </Panel>
  );
}

interface EffectivePermissions {
  isOwner: boolean;
  roles: { id: string; name: string }[];
  activeGroups: { id: string; name: string; isLead: boolean }[];
  permissions: { module: PermissionModule; action: PermissionAction }[];
}

/** Déclenche `onIdle` après `ms` sans clavier, souris ni toucher. */
function useIdle(ms: number, onIdle: () => void) {
  const cb = useRef(onIdle);
  cb.current = onIdle;
  useEffect(() => {
    let timer = window.setTimeout(() => cb.current(), ms);
    const reset = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => cb.current(), ms);
    };
    const events = ['keydown', 'pointerdown', 'pointermove', 'wheel'] as const;
    events.forEach((e) => window.addEventListener(e, reset, { passive: true }));
    return () => {
      window.clearTimeout(timer);
      events.forEach((e) => window.removeEventListener(e, reset));
    };
  }, [ms]);
}

/**
 * Écran d'accueil de la session : ouverture de caisse, vente, suivi du fonds (S6, S7).
 * lockAfterMs : délai imposé (tests) ; sinon le délai réglé par le titulaire est chargé.
 */
export function Home({
  cashier,
  lockAfterMs,
  onLock,
}: {
  cashier: Cashier;
  lockAfterMs?: number;
  onLock: () => void;
}) {
  const [perms, setPerms] = useState<EffectivePermissions | null>(null);
  const [lockMs, setLockMs] = useState(lockAfterMs ?? LOCK_AFTER_MS);
  // undefined : chargement ; null : aucune session de caisse ouverte.
  const [session, setSession] = useState<CashSession | null | undefined>(undefined);
  const [closing, setClosing] = useState(false);
  const [closed, setClosed] = useState<CashSession | null>(null);
  const [repaying, setRepaying] = useState(false);
  const [reversing, setReversing] = useState(false);
  const [moving, setMoving] = useState(false);
  const [correcting, setCorrecting] = useState(false);
  const [handingOver, setHandingOver] = useState(false);
  const [handedOver, setHandedOver] = useState<Handover | null>(null);
  const [shifts, setShifts] = useState<Shift[]>([]);
  useIdle(lockMs, onLock);

  useEffect(() => {
    void cachedGet<EffectivePermissions>('/auth/permissions', `perms:${cashier.id}`)
      .then(setPerms)
      .catch(() => setPerms(null));
    // Délai de verrouillage et shifts (rappel de relève) réglés au back-office.
    void cachedGet<{ lockMinutes: number; shifts?: Shift[] }>('/cash/settings', 'cashSettings')
      .then((s) => {
        if (lockAfterMs === undefined) setLockMs(s.lockMinutes * 60_000);
        setShifts(Array.isArray(s.shifts) ? s.shifts : []);
      })
      .catch(() => undefined);
  }, [lockAfterMs, cashier.id]);

  const has = (module: PermissionModule, action: PermissionAction) =>
    cashier.isOwner ||
    (perms?.permissions ?? []).some((p) => p.module === module && p.action === action);
  const canSell = has('sales', 'create');
  const canOpenCash = has('cash_session', 'create');
  const canCredit = has('customers', 'create');
  const canHandover = has('handover', 'create');
  const canReverse = has('cancellation', 'cancel');
  const canDiscount = has('discount_price', 'cancel') || has('discount_price', 'validate');
  const canMoveCash = has('cash_movement', 'create');
  const canCorrectPayment = has('payment_correction', 'create');

  const reloadSession = useCallback(() => {
    void cachedGet<CashSession | undefined>('/cash/sessions/current', `cashSession:${cashier.id}`)
      .then((s) => setSession(s ?? null))
      .catch(() => setSession(null));
  }, [cashier.id]);
  // Catalogue et stock gardés sur le poste pour vendre sans Internet, rafraîchis régulièrement.
  useEffect(() => {
    if (!canSell || cashier.offline) return;
    const refresh = () => void refreshCatalog().catch(() => undefined);
    refresh();
    const t = window.setInterval(refresh, 10 * 60_000);
    return () => window.clearInterval(t);
  }, [canSell, cashier.offline]);
  const outbox = useOutbox();
  const waiting = outbox.filter(
    (e) => e.userId === cashier.id && (e.status === 'local' || e.status === 'sent'),
  );
  const offline = cashier.offline === true;
  useEffect(() => {
    if (canSell && canOpenCash) reloadSession();
  }, [canSell, canOpenCash, reloadSession]);
  // Caisse ouverte ou fermée depuis le back-office (ADR-0034) : relue au retour sur cet écran.
  useEffect(() => {
    if (!canSell || !canOpenCash || offline) return;
    // Une erreur passagère ne change rien : la vente en cours reste à l'écran.
    const onFocus = () =>
      void cachedGet<CashSession | undefined>('/cash/sessions/current', `cashSession:${cashier.id}`)
        .then((s) => setSession(s ?? null))
        .catch(() => undefined);
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [canSell, canOpenCash, offline, cashier.id]);

  const byModule = new Map<PermissionModule, PermissionAction[]>();
  for (const p of perms?.permissions ?? [])
    byModule.set(p.module, [...(byModule.get(p.module) ?? []), p.action]);

  let main: ReactNode;
  if (!canSell || (perms !== null && !canOpenCash)) {
    main = (
      <section className="flex flex-col items-center justify-center rounded-2xl border-2 border-dashed border-slate-300 bg-white p-6 text-center sm:p-10">
        <div className="text-5xl">🧾</div>
        <h2 className="mt-4 text-xl font-semibold">Écran de vente</h2>
        <p className="mt-2 max-w-sm text-slate-600">
          {perms === null && !cashier.isOwner
            ? 'Chargement de vos droits…'
            : !canSell
              ? 'Votre rôle ne permet pas de vendre. Demandez au titulaire le droit « Vente — créer ».'
              : 'Votre rôle ne permet pas d’ouvrir une caisse. Demandez au titulaire le droit « Session de caisse — créer ».'}
        </p>
      </section>
    );
  } else if (handedOver) {
    main = <HandoverSummary handover={handedOver} onDone={onLock} />;
  } else if (closed) {
    main = <ClosedSummary session={closed} onDone={() => setClosed(null)} />;
  } else if (session === undefined) {
    main = <p className="text-slate-500">Chargement de votre caisse…</p>;
  } else if (session === null && offline) {
    main = (
      <section className="rounded-2xl bg-white p-6 text-center shadow-sm ring-1 ring-slate-200">
        <h2 className="text-xl font-semibold">Pas de caisse ouverte connue</h2>
        <p className="mt-2 text-slate-600">
          Sans Internet, on ne peut vendre que dans une caisse déjà ouverte sur ce poste. Ouvrez
          votre caisse quand la connexion revient.
        </p>
      </section>
    );
  } else if (session === null) {
    main = <OpenCashSession onOpened={setSession} />;
  } else {
    main = (
      <SaleScreen
        onSold={offline ? undefined : reloadSession}
        onSessionLost={reloadSession}
        canCredit={canCredit && !offline}
        canDiscount={canDiscount}
        seller={{ id: cashier.id, fullName: cashier.fullName }}
      />
    );
  }

  return (
    <div className="grid w-full max-w-6xl items-start gap-4 lg:grid-cols-[1fr_18rem] lg:gap-6">
      {session && !closed && !handedOver && !handingOver && (
        <RelayReminder
          shifts={shifts}
          onHandover={canHandover ? () => setHandingOver(true) : undefined}
        />
      )}
      {main}
      <aside className="no-print space-y-4 rounded-2xl bg-white p-4 shadow-sm ring-1 ring-slate-200 sm:p-6">
        {offline && (
          <div className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900 ring-1 ring-amber-300">
            <strong>Session hors-ligne.</strong> Seules les ventes simples sont possibles. Les
            chiffres de la caisse datent de la dernière connexion et ceux des autres postes peuvent
            avoir changé.
          </div>
        )}
        {waiting.length > 0 && (
          <div className="rounded-xl bg-slate-50 p-3 text-sm ring-1 ring-slate-200">
            {waiting.length} vente{waiting.length > 1 ? 's' : ''} hors-ligne en attente d’envoi (
            {new Intl.NumberFormat('fr-FR').format(waiting.reduce((t, e) => t + e.totalXof, 0))} F),
            pas encore dans les totaux de la caisse.
          </div>
        )}
        {session && !closed && !offline && (
          <div className="border-b border-slate-200 pb-4">
            <CashSummary
              session={session}
              onClose={() => setClosing(true)}
              onHandover={canHandover ? () => setHandingOver(true) : undefined}
            />
            {canCredit && (
              <Button variant="secondary" className="mt-2 w-full" onClick={() => setRepaying(true)}>
                Remboursement de crédit
              </Button>
            )}
            {canReverse && (
              <Button
                variant="secondary"
                className="mt-2 w-full"
                onClick={() => setReversing(true)}
              >
                Annuler / rembourser un ticket
              </Button>
            )}
            {canMoveCash && (
              <Button variant="secondary" className="mt-2 w-full" onClick={() => setMoving(true)}>
                Entrée / sortie de caisse
              </Button>
            )}
            {canCorrectPayment && (
              <Button
                variant="secondary"
                className="mt-2 w-full"
                onClick={() => setCorrecting(true)}
              >
                Corriger un moyen de paiement
              </Button>
            )}
          </div>
        )}
        <div>
          <div className="text-lg font-semibold">{cashier.fullName}</div>
          <div className="text-sm text-slate-600">
            {cashier.isOwner
              ? 'Titulaire'
              : perms?.roles.map((r) => r.name).join(', ') || 'Aucun rôle'}
          </div>
          {perms && perms.activeGroups.length > 0 && (
            <div className="mt-1 text-sm text-slate-600">
              Équipe : {perms.activeGroups.map((g) => g.name).join(', ')}
            </div>
          )}
        </div>
        <details>
          <summary className="cursor-pointer text-sm font-medium text-slate-700">
            Vos droits sur ce poste
          </summary>
          <div className="mt-2">
            {cashier.isOwner ? (
              <p className="text-sm text-slate-600">Tous les droits.</p>
            ) : byModule.size === 0 ? (
              <p className="text-sm text-amber-700">
                Aucun droit : demandez au titulaire de vous attribuer un rôle.
              </p>
            ) : (
              <ul className="space-y-1 text-sm">
                {[...byModule.entries()].map(([m, actions]) => (
                  <li key={m}>
                    <span className="font-medium">{MODULE_LABELS[m]}</span>
                    <span className="text-slate-500">
                      {' '}
                      — {actions.map((a) => ACTION_LABELS[a].toLowerCase()).join(', ')}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </details>
        <p className="text-xs text-slate-500">
          Le poste se verrouille seul après {Math.round(lockMs / 60000)} min sans activité. Votre
          caisse reste ouverte pendant le verrouillage.
        </p>
      </aside>
      {repaying && <RepaymentDialog onClose={() => setRepaying(false)} onRepaid={reloadSession} />}
      {reversing && <ReversalDialog onClose={() => setReversing(false)} onDone={reloadSession} />}
      {correcting && (
        <PaymentCorrectionDialog onClose={() => setCorrecting(false)} onDone={reloadSession} />
      )}
      {moving && session && (
        <CashMovementDialog
          availableXof={session.totals.expectedCashXof}
          onClose={() => setMoving(false)}
          onDone={reloadSession}
        />
      )}
      {handingOver && session && (
        <HandoverDialog
          session={session}
          onCancel={() => setHandingOver(false)}
          onDone={(h) => {
            setHandingOver(false);
            setSession(null);
            setHandedOver(h);
          }}
        />
      )}
      {closing && session && (
        <CloseCashSession
          session={session}
          onCancel={() => setClosing(false)}
          onClosed={(s) => {
            setClosing(false);
            setSession(null);
            setClosed(s);
          }}
        />
      )}
    </div>
  );
}
