import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { post, tokenStore } from '../api';
import { deviceStore } from '../device';
import type { LoginResult } from '../types';
import { Button, ErrorBox, Field, inputClass, Modal, PasswordField, useAction } from '../ui';
import { AuthLayout, guessDeviceName } from './Auth';

/**
 * Pages ouvertes depuis un e-mail (activation, nouveau mot de passe, adresse à confirmer) et
 * demandes correspondantes (ADR-0032). Le jeton est après « # » : il ne part que dans le corps des
 * requêtes à l'API.
 */
const linkToken = () =>
  new URLSearchParams(window.location.hash.split('?')[1] ?? '').get('jeton') ?? '';

interface OpenedAccess {
  device: { id: string };
  secret: string;
  session: LoginResult;
}

/** Garde l'appareil et la session, puis ouvre le back-office sans laisser le lien dans l'historique. */
function enter(access: OpenedAccess) {
  deviceStore.set({ id: access.device.id, secret: access.secret });
  tokenStore.set(access.session.token);
  window.location.replace('#/');
}

const PASSWORD_HINT = '10 caractères minimum, avec des lettres et des chiffres.';

/** Relit le lien au chargement : on sait tout de suite s'il est encore valable. */
function usePreview<T>(path: string) {
  const [data, setData] = useState<T | null>(null);
  const { error, run } = useAction();
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void run(async () => setData(await post<T>(path, { token: linkToken() })));
  }, []);
  return { data, error };
}

function LinkProblem({ error, children }: { error: string | null; children: ReactNode }) {
  if (!error) return <p className="text-sm text-slate-500">Vérification du lien…</p>;
  return (
    <div className="space-y-4">
      <ErrorBox error={error} />
      <div className="text-sm text-slate-600">{children}</div>
    </div>
  );
}

const BackToLogin = () => (
  <a href="#/" className="block text-center text-sm font-medium text-pharvo-700 underline">
    Aller à la connexion
  </a>
);

// --- Activation du compte ------------------------------------------------------------------------

interface ActivationPreview {
  pharmacyName: string;
  ownerFullName: string;
  email: string;
}

export function ActivationPage() {
  const { data, error } = usePreview<ActivationPreview>('/activation/preview');
  return (
    <AuthLayout
      title="Activer mon compte"
      subtitle={
        data ? `${data.pharmacyName} est validée. Dernière étape : votre mot de passe.` : undefined
      }
    >
      {data ? (
        <ActivationForm preview={data} />
      ) : (
        <LinkProblem error={error}>
          Compte déjà activé ?{' '}
          <a href="#/" className="font-medium text-pharvo-700 underline">
            Connectez-vous
          </a>
          . Sinon, demandez un nouveau lien à l’équipe PHARVO.
        </LinkProblem>
      )}
    </AuthLayout>
  );
}

function ActivationForm({ preview }: { preview: ActivationPreview }) {
  const words = preview.ownerFullName.trim().split(/\s+/);
  const [firstName, setFirstName] = useState(words.slice(0, -1).join(' ') || (words[0] ?? ''));
  const [lastName, setLastName] = useState(words.length > 1 ? (words.at(-1) ?? '') : '');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const { busy, error, setError, run } = useAction();

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (password !== confirm) return setError('Les deux mots de passe sont différents');
    void run(async () =>
      enter(
        await post<OpenedAccess>('/activation', {
          token: linkToken(),
          firstName,
          lastName,
          password,
          deviceName: guessDeviceName(),
        }),
      ),
    );
  };

  return (
    <form onSubmit={submit} className="space-y-4">
      <Field label="Prénom">
        <input
          className={inputClass}
          required
          maxLength={60}
          autoComplete="given-name"
          value={firstName}
          onChange={(e) => setFirstName(e.target.value)}
        />
      </Field>
      <Field label="Nom">
        <input
          className={inputClass}
          required
          maxLength={60}
          autoComplete="family-name"
          value={lastName}
          onChange={(e) => setLastName(e.target.value)}
        />
      </Field>
      <Field label="E-mail" hint="Adresse vérifiée. Vous l’utiliserez pour vous connecter.">
        <input
          className="w-full cursor-not-allowed rounded-md border border-slate-200 bg-slate-100 px-3 py-2 text-sm text-slate-600 outline-none"
          type="email"
          autoComplete="username"
          readOnly
          value={preview.email}
        />
      </Field>
      <PasswordField
        label="Mot de passe"
        hint={PASSWORD_HINT}
        autoComplete="new-password"
        required
        minLength={10}
        value={password}
        onChange={(e) => setPassword(e.target.value)}
      />
      <PasswordField
        label="Confirmer le mot de passe"
        autoComplete="new-password"
        required
        value={confirm}
        onChange={(e) => setConfirm(e.target.value)}
      />
      <ErrorBox error={error} />
      <Button type="submit" className="w-full" disabled={busy}>
        {busy ? 'Activation…' : 'Activer mon compte'}
      </Button>
    </form>
  );
}

// --- Mot de passe oublié ---------------------------------------------------------------------------

export function ForgotPasswordPage() {
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState(false);
  const { busy, error, run } = useAction();
  if (sent)
    return (
      <AuthLayout title="Regardez vos e-mails">
        <div className="space-y-4">
          <p className="text-sm text-slate-700">
            Si un compte PHARVO utilise l’adresse{' '}
            <strong className="break-all">{email.trim()}</strong>, un lien valable 1 heure vient d’y
            être envoyé. Pensez aux courriers indésirables.
          </p>
          <BackToLogin />
        </div>
      </AuthLayout>
    );
  return (
    <AuthLayout
      title="Mot de passe oublié"
      subtitle="Recevez un lien par e-mail pour en choisir un nouveau."
    >
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          void run(() => post('/auth/password-reset', { email })).then((ok) => ok && setSent(true));
        }}
      >
        <Field label="E-mail">
          <input
            className={inputClass}
            type="email"
            autoComplete="username"
            required
            autoFocus
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        </Field>
        <ErrorBox error={error} />
        <Button type="submit" className="w-full" disabled={busy}>
          {busy ? 'Envoi…' : 'Recevoir un lien'}
        </Button>
        <p className="text-xs text-slate-500">
          Aucune adresse e-mail sur votre compte ? Adressez-vous au titulaire de votre officine ou à
          l’équipe PHARVO.
        </p>
        <BackToLogin />
      </form>
    </AuthLayout>
  );
}

export function ResetPasswordPage() {
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [done, setDone] = useState(false);
  const { busy, error, setError, run } = useAction();

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (password !== confirm) return setError('Les deux mots de passe sont différents');
    void run(async () => {
      const { access } = await post<{ access: OpenedAccess | null }>(
        '/auth/password-reset/confirm',
        { token: linkToken(), password, deviceName: guessDeviceName() },
      );
      if (access) return enter(access);
      tokenStore.clear();
      setDone(true);
    });
  };

  if (done)
    return (
      <AuthLayout title="Mot de passe changé">
        <div className="space-y-4">
          <p className="text-sm text-slate-700">
            Vos sessions ouvertes ont été fermées. Connectez-vous avec votre nouveau mot de passe.
          </p>
          <BackToLogin />
        </div>
      </AuthLayout>
    );
  return (
    <AuthLayout title="Nouveau mot de passe">
      <form onSubmit={submit} className="space-y-4">
        <PasswordField
          label="Nouveau mot de passe"
          hint={PASSWORD_HINT}
          autoComplete="new-password"
          required
          minLength={10}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
        <PasswordField
          label="Confirmer le mot de passe"
          autoComplete="new-password"
          required
          value={confirm}
          onChange={(e) => setConfirm(e.target.value)}
        />
        <ErrorBox error={error} />
        <Button type="submit" className="w-full" disabled={busy}>
          {busy ? 'Enregistrement…' : 'Enregistrer'}
        </Button>
        <a
          href="#/mot-de-passe-oublie"
          className="block text-center text-sm font-medium text-pharvo-700 underline"
        >
          Demander un nouveau lien
        </a>
      </form>
    </AuthLayout>
  );
}

// --- Adresse e-mail du compte ------------------------------------------------------------------------

export function EmailConfirmPage() {
  const { data, error } = usePreview<{ email: string; fullName: string; pharmacyName: string }>(
    '/auth/email/preview',
  );
  const [done, setDone] = useState(false);
  const action = useAction();
  return (
    <AuthLayout title={done ? 'Adresse confirmée' : 'Confirmer mon adresse'}>
      {!data ? (
        <LinkProblem error={error}>
          Demandez un nouveau lien depuis « Mon adresse e-mail », dans le menu du back-office.
        </LinkProblem>
      ) : done ? (
        <div className="space-y-4">
          <p className="text-sm text-slate-700">
            Vous pouvez maintenant vous connecter avec{' '}
            <strong className="break-all">{data.email}</strong>.
          </p>
          <BackToLogin />
        </div>
      ) : (
        <div className="space-y-4">
          <p className="text-sm text-slate-700">
            <strong className="break-all">{data.email}</strong> servira à se connecter au compte de{' '}
            <strong>{data.fullName}</strong>, {data.pharmacyName}. Ne confirmez que s’il s’agit de
            votre compte.
          </p>
          <ErrorBox error={action.error} />
          <Button
            className="w-full"
            disabled={action.busy}
            onClick={() =>
              void action
                .run(() => post('/auth/email/confirm', { token: linkToken() }))
                .then((ok) => ok && setDone(true))
            }
          >
            Confirmer mon adresse
          </Button>
        </div>
      )}
    </AuthLayout>
  );
}

/** Depuis le menu : ajouter ou changer son adresse. Elle ne compte qu'une fois vérifiée. */
export function EmailModal({ current, onClose }: { current: string | null; onClose: () => void }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [sent, setSent] = useState(false);
  const { busy, error, run } = useAction();
  return (
    <Modal title="Mon adresse e-mail" onClose={onClose}>
      {sent ? (
        <>
          <p className="text-sm text-slate-700">
            Un lien valable 24 heures a été envoyé à{' '}
            <strong className="break-all">{email.trim()}</strong>. Ouvrez-le pour confirmer
            l’adresse.
          </p>
          <Button className="w-full" onClick={onClose}>
            Fermer
          </Button>
        </>
      ) : (
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            void run(() => post('/auth/email', { email, password })).then(
              (ok) => ok && setSent(true),
            );
          }}
        >
          <p className="text-sm text-slate-600">
            {current ? (
              <>
                Adresse actuelle : <strong className="break-all">{current}</strong>. Elle reste
                valable jusqu’à la confirmation de la nouvelle.
              </>
            ) : (
              'Elle remplacera votre identifiant à la connexion. L’identifiant continue de marcher.'
            )}
          </p>
          <Field label={current ? 'Nouvelle adresse e-mail' : 'Adresse e-mail'}>
            <input
              className={inputClass}
              type="email"
              autoComplete="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </Field>
          <PasswordField
            label="Votre mot de passe"
            autoComplete="current-password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
          <ErrorBox error={error} />
          <Button type="submit" className="w-full" disabled={busy}>
            {busy ? 'Envoi…' : 'Recevoir le lien de confirmation'}
          </Button>
        </form>
      )}
    </Modal>
  );
}
