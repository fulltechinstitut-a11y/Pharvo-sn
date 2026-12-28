import QRCode from 'qrcode';
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { ApiError, post, tokenStore } from '../api';
import { deviceStore } from '../device';
import type { LoginResult, Me } from '../types';
import { Button, ErrorBox, Field, inputClass, PasswordField, useAction } from '../ui';

export function AuthLayout({
  title,
  subtitle,
  offerSignup = false,
  children,
}: {
  title: string;
  subtitle?: string;
  /** Lien d'inscription : sur la page de connexion seulement. */
  offerSignup?: boolean;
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
        {offerSignup && (
          <p className="mt-6 border-t border-slate-100 pt-4 text-center text-sm text-slate-600">
            Votre officine n’utilise pas encore PHARVO ?{' '}
            <a href="#/inscription" className="font-medium text-pharvo-700 underline">
              Inscrire mon officine
            </a>
          </p>
        )}
      </div>
    </div>
  );
}

/** Nom proposé pour l'appareil, d'après le navigateur : « Ordinateur Windows · Chrome ». */
export function guessDeviceName(ua = navigator.userAgent): string {
  const first = (list: [RegExp, string][]) => list.find(([re]) => re.test(ua))?.[1];
  const tablet = /iPad|Tablet/i.test(ua) || (/Android/i.test(ua) && !/Mobile/i.test(ua));
  const type = tablet ? 'Tablette' : /Mobi|iPhone|Android/i.test(ua) ? 'Téléphone' : 'Ordinateur';
  const system = first([
    [/iPhone/, 'iPhone'],
    [/iPad/, 'iPad'],
    [/Android/, 'Android'],
    [/Windows/, 'Windows'],
    [/CrOS/, 'ChromeOS'],
    [/Macintosh/, 'Mac'],
    [/Linux/, 'Linux'],
  ]);
  // Ordre voulu : Edge et Opera se présentent aussi comme Chrome, et Chrome comme Safari.
  const browser = first([
    [/Edg/, 'Edge'],
    [/OPR/, 'Opera'],
    [/Firefox|FxiOS/, 'Firefox'],
    [/Chrome|CriOS/, 'Chrome'],
    [/Safari/, 'Safari'],
  ]);
  return `${type}${system ? ` ${system}` : ''}${browser ? ` · ${browser}` : ''}`;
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
          ← Revenir à la connexion
        </button>
      </form>
    </AuthLayout>
  );
}

/**
 * Connexion (ADR-0032, ADR-0033) : e-mail et mot de passe. Un nouvel appareil est ajouté tout seul
 * quand le titulaire s'y connecte ; le code à 6 chiffres n'est demandé que si le serveur l'exige.
 * L'ancien identifiant reste accepté dans le même champ.
 */
export function Login({ onLoggedIn }: { onLoggedIn: () => void }) {
  const [step, setStep] = useState<'credentials' | 'code' | 'device_codes'>('credentials');
  const [login, setLogin] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [deviceName, setDeviceName] = useState(() => guessDeviceName());
  const { busy, error, setError, run } = useAction();
  const id = login.trim().toLowerCase();

  /** Ajoute cet appareil avec le compte du titulaire et ouvre sa session. */
  const enroll = async (withCode?: string) => {
    const r = await post<{
      device: { id: string };
      secret: string;
      session: LoginResult | null;
    }>('/auth/enroll-device', {
      login: id,
      password,
      ...(withCode ? { code: withCode } : {}),
      deviceName: deviceName.trim(),
      kind: 'backoffice',
    });
    deviceStore.set({ id: r.device.id, secret: r.secret });
    if (r.session) tokenStore.set(r.session.token);
    onLoggedIn();
  };

  const enrollWithoutCode = async () => {
    try {
      await enroll();
    } catch (err) {
      if (err instanceof ApiError && err.code === 'mfa_code_required') {
        setCode('');
        return setStep('code');
      }
      if (err instanceof ApiError && err.code === 'invalid_credentials')
        throw new Error(
          'Identifiants invalides. Employé sur un nouvel appareil ? Le titulaire doit d’abord s’y connecter une fois.',
        );
      throw err;
    }
  };

  const submitCredentials = (e: FormEvent) => {
    e.preventDefault();
    const device = deviceStore.get();
    const withEmail = id.includes('@');
    void run(async () => {
      if (!withEmail && !device) return enrollWithoutCode();
      try {
        const known = device ? { deviceId: device.id, deviceSecret: device.secret } : {};
        const r = withEmail
          ? await post<LoginResult>('/auth/email-login', { email: id, password, ...known })
          : await post<LoginResult>('/auth/login', { login: id, password, ...known });
        tokenStore.set(r.token);
        onLoggedIn();
      } catch (err) {
        if (err instanceof ApiError && err.code === 'new_device') return enrollWithoutCode();
        if (err instanceof ApiError && err.code === 'device_not_authorized' && !withEmail) {
          // Appareil retiré par le titulaire : on repart comme sur un nouvel appareil.
          deviceStore.clear();
          return enrollWithoutCode();
        }
        throw err;
      }
    });
  };

  const submitCode = (e: FormEvent) => {
    e.preventDefault();
    void run(() => enroll(code));
  };

  if (step === 'device_codes') {
    const back = () => setStep('credentials');
    return <DeviceCodesForm onDone={back} onBack={back} />;
  }

  if (step === 'code')
    return (
      <AuthLayout
        title="Nouvel appareil"
        subtitle="Saisissez le code à 6 chiffres affiché dans votre application d’authentification. Il ne sera redemandé sur cet appareil que dans 30 jours."
      >
        <form onSubmit={submitCode} className="space-y-4">
          <CodeInput value={code} onChange={setCode} />
          <Field
            label="Nom de cet appareil"
            hint="Pour le reconnaître et pouvoir le retirer s’il est perdu."
          >
            <input
              className={inputClass}
              value={deviceName}
              onChange={(e) => setDeviceName(e.target.value)}
              required
              minLength={2}
              maxLength={60}
            />
          </Field>
          <ErrorBox error={error} />
          <Button
            type="submit"
            className="w-full"
            disabled={busy || code.length !== 6 || deviceName.trim().length < 2}
          >
            {busy ? 'Vérification…' : 'Continuer'}
          </Button>
          <p className="text-xs text-slate-500">
            Vous êtes employé ? Demandez au titulaire de se connecter une fois sur cet appareil.
            Ensuite, chacun utilise son propre compte.
          </p>
          <Button
            variant="ghost"
            className="w-full"
            onClick={() => {
              setError(null);
              setStep('credentials');
            }}
          >
            Retour
          </Button>
        </form>
      </AuthLayout>
    );

  return (
    <AuthLayout title="Connexion" offerSignup>
      <form onSubmit={submitCredentials} className="space-y-4">
        <Field
          label="E-mail"
          hint="Pas encore d’e-mail sur votre compte ? Saisissez votre identifiant."
        >
          <input
            className={inputClass}
            value={login}
            onChange={(e) => {
              setLogin(e.target.value);
              setError(null);
            }}
            inputMode="email"
            autoCapitalize="none"
            autoComplete="username"
            spellCheck={false}
            required
            autoFocus
          />
        </Field>
        <PasswordField
          label="Mot de passe"
          value={password}
          onChange={(e) => {
            setPassword(e.target.value);
            setError(null);
          }}
          autoComplete="current-password"
          required
        />
        <ErrorBox error={error} />
        <Button type="submit" className="w-full" disabled={busy}>
          {busy ? 'Connexion…' : 'Se connecter'}
        </Button>
        <a
          href="#/mot-de-passe-oublie"
          className="block text-center text-sm font-medium text-pharvo-700 underline"
        >
          Mot de passe oublié ?
        </a>
        <button
          type="button"
          onClick={() => setStep('device_codes')}
          className="block w-full text-center text-xs text-slate-500 underline"
        >
          J’ai reçu les codes d’un poste préparé à l’avance
        </button>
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
      subtitle={`${me.fullName}, en tant que titulaire, un code de votre téléphone vous sera demandé sur chaque nouvel appareil, puis tous les 30 jours.`}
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
