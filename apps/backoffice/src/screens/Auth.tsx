import QRCode from 'qrcode';
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { ApiError, post, tokenStore } from '../api';
import { deviceStore } from '../device';
import type { LoginResult, Me } from '../types';
import { Button, ErrorBox, Field, inputClass, useAction } from '../ui';

function AuthLayout({
  title,
  subtitle,
  children,
}: {
  title: string;
  subtitle?: string;
  children: ReactNode;
}) {
  return (
    <div className="flex min-h-screen items-center justify-center bg-gradient-to-br from-pharvo-700 to-pharvo-600 p-4">
      <div className="w-full max-w-sm rounded-xl bg-white p-8 shadow-2xl">
        <div className="mb-6 flex items-center gap-3">
          <img src="/logo.png" alt="" className="h-10 w-10 rounded" />
          <div>
            <div className="text-lg font-semibold text-pharvo-700">PHARVO</div>
            <div className="text-xs text-slate-500">Back-office gérant</div>
          </div>
        </div>
        <h1 className="text-xl font-semibold text-slate-900">{title}</h1>
        {subtitle && <p className="mt-1 text-sm text-slate-600">{subtitle}</p>}
        <div className="mt-6">{children}</div>
        <p className="mt-6 border-t border-slate-100 pt-4 text-center text-sm text-slate-600">
          Votre officine n’utilise pas encore PHARVO ?{' '}
          <a href="#/inscription" className="font-medium text-pharvo-700 underline">
            Inscrire mon officine
          </a>
        </p>
      </div>
    </div>
  );
}

/** Nom proposé pour l'appareil, d'après le navigateur (modifiable). */
export function guessDeviceName(ua = navigator.userAgent): string {
  if (/iPad|Tablet/i.test(ua) || (/Android/i.test(ua) && !/Mobile/i.test(ua))) return 'Tablette';
  if (/Mobi|iPhone|Android/i.test(ua)) return 'Téléphone';
  return 'Ordinateur';
}

/**
 * Première ouverture sur cet appareil. Le titulaire l'ajoute avec SON identifiant, son mot de
 * passe et le code à 6 chiffres de son application : pas de code de poste à recopier. Les codes
 * du poste restent possibles (lien en bas) pour les postes préparés à l'avance.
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
  const [name, setName] = useState(() => guessDeviceName());
  const { busy, error, run } = useAction();

  const submit = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      const r = await post<{
        device: { id: string };
        secret: string;
        session: LoginResult | null;
      }>('/auth/enroll-device', {
        login: login.trim(),
        password,
        code,
        deviceName: name.trim(),
        kind: 'backoffice',
      });
      deviceStore.set({ id: r.device.id, secret: r.secret });
      if (r.session) tokenStore.set(r.session.token);
      onDone();
    });
  };

  return (
    <AuthLayout
      title="Ajouter cet appareil"
      subtitle="Première ouverture sur ce téléphone, cette tablette ou cet ordinateur. Le titulaire se connecte une fois avec SON identifiant : l'appareil est alors ajouté à la pharmacie."
    >
      <form onSubmit={submit} className="space-y-4">
        <Field label="Identifiant du titulaire">
          <input
            className={inputClass}
            value={login}
            onChange={(e) => setLogin(e.target.value)}
            placeholder="ex. fatou.sarr"
            autoCapitalize="none"
            autoComplete="username"
            required
            autoFocus
          />
        </Field>
        <Field label="Mot de passe">
          <input
            className={inputClass}
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="Votre mot de passe"
            autoComplete="current-password"
            required
          />
        </Field>
        <Field
          label="Code à 6 chiffres"
          hint="Affiché dans votre application d'authentification (Google Authenticator…)."
        >
          <input
            className={`${inputClass} font-mono tracking-[0.3em]`}
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
            placeholder="123456"
            required
          />
        </Field>
        <Field label="Nom de cet appareil" hint="Pour le reconnaître dans le menu « Postes ».">
          <input
            className={inputClass}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="ex. Téléphone de Fatou"
            required
          />
        </Field>
        <ErrorBox error={error} />
        <Button
          type="submit"
          className="w-full"
          disabled={
            busy || !login.trim() || !password || code.length !== 6 || name.trim().length < 2
          }
        >
          {busy ? 'Ajout en cours…' : 'Ajouter cet appareil et me connecter'}
        </Button>
        <p className="text-xs text-slate-500">
          Vous êtes employé ? Demandez au titulaire de faire cette étape une fois sur cet appareil.
          Ensuite, chacun se connecte avec son propre identifiant.
        </p>
        <button
          type="button"
          onClick={onUseCodes}
          className="text-xs font-medium text-pharvo-700 underline"
        >
          J'ai reçu les codes d'un poste préparé à l'avance
        </button>
      </form>
    </AuthLayout>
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
    <AuthLayout
      title="Saisir les codes du poste"
      subtitle="Ce ne sont ni votre nom ni votre e-mail : ce sont deux codes affichés au titulaire quand il prépare un poste dans le menu « Postes »."
    >
      <form onSubmit={submit} className="space-y-4">
        <Field
          label="Identifiant du poste"
          hint="Code de 36 caractères : chiffres, lettres a à f et tirets."
        >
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
        </Field>
        <Field
          label="Secret du poste"
          hint="Code de lettres, chiffres, « - » et « _ », affiché une seule fois au titulaire. Copiez-le sans espace."
        >
          <input
            className={inputClass}
            type="password"
            value={secret}
            onChange={(e) => setSecret(e.target.value)}
            placeholder="Code secret de 43 caractères"
            autoComplete="off"
            required
          />
        </Field>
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
    </AuthLayout>
  );
}

const DEVICE_ERRORS = new Set(['device_not_authorized', 'device_revoked']);

export function Login({
  onLoggedIn,
  onResetDevice,
}: {
  onLoggedIn: () => void;
  onResetDevice: () => void;
}) {
  const [login, setLogin] = useState('');
  const [password, setPassword] = useState('');
  const [deviceProblem, setDeviceProblem] = useState(false);
  const { busy, error, setError, run } = useAction();

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const device = deviceStore.get();
    if (!device) return onResetDevice();
    void run(async () => {
      try {
        const r = await post<LoginResult>('/auth/login', {
          deviceId: device.id,
          deviceSecret: device.secret,
          login: login.trim(),
          password,
        });
        tokenStore.set(r.token);
        onLoggedIn();
      } catch (err) {
        if (err instanceof ApiError && DEVICE_ERRORS.has(err.code)) setDeviceProblem(true);
        throw err;
      }
    });
  };

  return (
    <AuthLayout
      title="Connexion"
      subtitle="Saisissez VOTRE identifiant et VOTRE mot de passe personnels (pas les codes du poste). Chaque action est signée de votre nom : n'utilisez jamais le compte d'un collègue."
    >
      <form onSubmit={submit} className="space-y-4">
        <Field
          label="Votre identifiant"
          hint="Donné par le titulaire à la création de votre compte."
        >
          <input
            className={inputClass}
            value={login}
            onChange={(e) => setLogin(e.target.value)}
            placeholder="ex. fatou.sarr (pas l'identifiant du poste)"
            autoCapitalize="none"
            autoComplete="username"
            required
            autoFocus
          />
        </Field>
        <Field label="Votre mot de passe">
          <input
            className={inputClass}
            type="password"
            value={password}
            onChange={(e) => {
              setPassword(e.target.value);
              setError(null);
            }}
            placeholder="Votre mot de passe personnel"
            autoComplete="current-password"
            required
          />
        </Field>
        <ErrorBox error={error} />
        <Button type="submit" className="w-full" disabled={busy}>
          {busy ? 'Connexion…' : 'Se connecter'}
        </Button>
        {deviceProblem && (
          <Button variant="ghost" className="w-full" onClick={onResetDevice}>
            Ressaisir l'identité de ce poste
          </Button>
        )}
      </form>
    </AuthLayout>
  );
}

function CodeInput({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <input
      className={`${inputClass} text-center font-mono text-2xl tracking-[0.5em]`}
      inputMode="numeric"
      autoComplete="one-time-code"
      maxLength={6}
      value={value}
      onChange={(e) => onChange(e.target.value.replace(/\D/g, ''))}
      autoFocus
      aria-label="Code à 6 chiffres"
    />
  );
}

/** Titulaire : première activation de la double authentification (application TOTP). */
export function MfaEnroll({
  me,
  onDone,
  onLogout,
}: {
  me: Me;
  onDone: () => void;
  onLogout: () => void;
}) {
  const [setup, setSetup] = useState<{ secret: string; qr: string } | null>(null);
  const [code, setCode] = useState('');
  const { busy, error, run } = useAction();
  const started = useRef(false);

  useEffect(() => {
    // Une seule préparation (le mode strict de React rejoue les effets) : un nouvel appel
    // remplacerait la clé côté serveur et le QR code affiché deviendrait faux.
    if (started.current) return;
    started.current = true;
    void run(async () => {
      const s = await post<{ secret: string; otpauthUri: string }>('/auth/mfa/setup');
      setSetup({
        secret: s.secret,
        qr: await QRCode.toDataURL(s.otpauthUri, { margin: 1, width: 200 }),
      });
    });
  }, []);

  return (
    <AuthLayout
      title="Activer la double authentification"
      subtitle={`${me.fullName}, en tant que titulaire, un code de votre téléphone vous sera demandé à chaque connexion.`}
    >
      <ol className="mb-4 list-decimal space-y-1 pl-5 text-sm text-slate-700">
        <li>
          Installez Google Authenticator, Microsoft Authenticator ou une application équivalente.
        </li>
        <li>Scannez ce code avec l'application.</li>
        <li>Saisissez le code à 6 chiffres qu'elle affiche.</li>
      </ol>
      {setup ? (
        <div className="mb-4 flex flex-col items-center gap-2">
          <img src={setup.qr} alt="QR code d'enrôlement" className="h-48 w-48" />
          <details className="text-xs text-slate-500">
            <summary className="cursor-pointer">Saisie manuelle de la clé</summary>
            <code className="mt-1 block break-all rounded bg-slate-100 p-2">{setup.secret}</code>
          </details>
        </div>
      ) : (
        !error && <p className="mb-4 text-sm text-slate-500">Préparation…</p>
      )}
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          void run(async () => {
            await post('/auth/mfa/activate', { code });
            onDone();
          });
        }}
      >
        <CodeInput value={code} onChange={setCode} />
        <ErrorBox error={error} />
        <Button type="submit" className="w-full" disabled={busy || code.length !== 6 || !setup}>
          Activer
        </Button>
        <Button variant="ghost" className="w-full" onClick={onLogout}>
          Se déconnecter
        </Button>
      </form>
    </AuthLayout>
  );
}

export function MfaVerify({
  me,
  onDone,
  onLogout,
}: {
  me: Me;
  onDone: () => void;
  onLogout: () => void;
}) {
  const [code, setCode] = useState('');
  const { busy, error, run } = useAction();
  return (
    <AuthLayout
      title="Code de vérification"
      subtitle={`${me.fullName}, saisissez le code affiché par votre application d'authentification.`}
    >
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          void run(async () => {
            await post('/auth/mfa/verify', { code });
            onDone();
          });
        }}
      >
        <CodeInput value={code} onChange={setCode} />
        <ErrorBox error={error} />
        <Button type="submit" className="w-full" disabled={busy || code.length !== 6}>
          Vérifier
        </Button>
        <Button variant="ghost" className="w-full" onClick={onLogout}>
          Se déconnecter
        </Button>
      </form>
    </AuthLayout>
  );
}
