import { PLAN_KEYS, PLAN_LABELS, TRIAL_DAYS, type PlanKey } from '@pharvo/domain';
import { useState, type FormEvent } from 'react';
import { ApiError } from '../api';
import { Button, ErrorBox, Field, inputClass } from '../ui';

interface Form {
  pharmacyName: string;
  city: string;
  address: string;
  licenseNumber: string;
  ownerFullName: string;
  email: string;
  phone: string;
  website: string;
}

/**
 * Inscription d'une officine (ADR-0032) : la demande est vérifiée par l'équipe PHARVO, puis le
 * responsable crée son compte avec le lien reçu par e-mail. L'essai gratuit démarre à l'activation.
 */
const STEPS = ['Votre demande', 'Vérification par PHARVO', 'Création de votre mot de passe'];

function Steps({ current }: { current: number }) {
  return (
    <ol className="grid gap-2 text-sm sm:grid-cols-3" aria-label="Étapes de l’inscription">
      {STEPS.map((s, i) => (
        <li
          key={s}
          aria-current={i === current ? 'step' : undefined}
          className={`rounded-md px-3 py-2 ring-1 ${
            i === current
              ? 'bg-pharvo-50 font-medium text-pharvo-700 ring-pharvo-600'
              : 'text-slate-500 ring-slate-200'
          }`}
        >
          {i < current ? '✓' : `${i + 1}.`} {s}
        </li>
      ))}
    </ol>
  );
}

export function SignupPage() {
  // Forfait choisi sur le site : repris tel quel, sans le redemander.
  const [plan] = useState(() => {
    const p = new URLSearchParams(window.location.hash.split('?')[1] ?? '').get('forfait');
    return PLAN_KEYS.includes(p as PlanKey) ? (p as PlanKey) : null;
  });
  const [form, setForm] = useState<Form>({
    pharmacyName: '',
    city: '',
    address: '',
    licenseNumber: '',
    ownerFullName: '',
    email: '',
    phone: '',
    website: '',
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);

  const set = <K extends keyof Form>(k: K, v: Form[K]) => setForm((f) => ({ ...f, [k]: v }));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/signup', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          ...form,
          ...(plan ? { plan } : {}),
        }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { message?: string; code?: string };
        throw new ApiError(res.status, body.code ?? 'error', body.message ?? 'Envoi impossible');
      }
      setSent(true);
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : 'Serveur injoignable. Vérifiez votre connexion et réessayez.',
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-dvh bg-slate-50 px-3 py-6 sm:py-10">
      <div className="mx-auto max-w-2xl">
        <div className="mb-6 flex items-center gap-3">
          <img src="/logo.png" alt="" className="h-10 w-10 rounded" />
          <div>
            <div className="font-semibold">PHARVO</div>
            <div className="text-sm text-slate-500">
              Votre officine. Votre équipe. Votre contrôle.
            </div>
          </div>
        </div>

        {sent ? (
          <div className="space-y-4 rounded-lg bg-white p-5 shadow-sm ring-1 ring-slate-200 sm:p-8">
            <Steps current={1} />
            <h1 className="text-xl font-semibold">Demande envoyée</h1>
            <p className="text-slate-700">
              Merci. L’équipe PHARVO vérifie votre officine. Vous recevrez ensuite à l’adresse{' '}
              <strong className="break-all">{form.email.trim()}</strong> un lien pour choisir votre
              mot de passe. Pensez à regarder aussi dans les courriers indésirables.
            </p>
            <p className="text-slate-700">
              Votre essai gratuit de {TRIAL_DAYS} jours démarre quand vous activez votre compte.
            </p>
            <a className="text-pharvo-700 underline" href="https://pharvo-sn.vercel.app">
              Retour au site PHARVO
            </a>
          </div>
        ) : (
          <form
            onSubmit={(e) => void submit(e)}
            className="space-y-5 rounded-lg bg-white p-5 shadow-sm ring-1 ring-slate-200 sm:p-8"
          >
            <Steps current={0} />
            <div>
              <h1 className="text-xl font-semibold sm:text-2xl">Inscrire mon officine</h1>
              <p className="mt-1 text-sm text-slate-600">
                Essai gratuit de {TRIAL_DAYS} jours, toutes les fonctionnalités disponibles. Votre
                demande est vérifiée par l’équipe PHARVO avant l’ouverture de vos accès : aucun
                paiement n’est demandé maintenant.
              </p>
              {plan && (
                <p className="mt-1 text-sm text-slate-600">
                  Forfait choisi : <strong>{PLAN_LABELS[plan]}</strong>. Vous le confirmerez avant
                  la fin de l’essai.
                </p>
              )}
            </div>

            <fieldset className="grid gap-4 sm:grid-cols-2">
              <legend className="mb-2 font-medium">L’officine</legend>
              <Field label="Nom de l’officine">
                <input
                  className={inputClass}
                  required
                  minLength={3}
                  maxLength={120}
                  value={form.pharmacyName}
                  onChange={(e) => set('pharmacyName', e.target.value)}
                />
              </Field>
              <Field label="Ville">
                <input
                  className={inputClass}
                  required
                  minLength={2}
                  maxLength={80}
                  placeholder="ex. Saint-Louis"
                  value={form.city}
                  onChange={(e) => set('city', e.target.value)}
                />
              </Field>
              <Field label="Adresse">
                <input
                  className={inputClass}
                  required
                  minLength={3}
                  maxLength={200}
                  value={form.address}
                  onChange={(e) => set('address', e.target.value)}
                />
              </Field>
              <Field
                label="Numéro d’autorisation"
                hint="Autorisation d’exploiter l’officine. Elle sert à vérifier votre demande."
              >
                <input
                  className={inputClass}
                  required
                  minLength={2}
                  maxLength={60}
                  value={form.licenseNumber}
                  onChange={(e) => set('licenseNumber', e.target.value)}
                />
              </Field>
            </fieldset>

            <fieldset className="grid gap-4 sm:grid-cols-2">
              <legend className="mb-2 font-medium">Le responsable</legend>
              <Field label="Nom complet">
                <input
                  className={inputClass}
                  required
                  minLength={3}
                  maxLength={120}
                  value={form.ownerFullName}
                  autoComplete="name"
                  onChange={(e) => set('ownerFullName', e.target.value)}
                />
              </Field>
              <Field label="E-mail" hint="Il servira à activer votre compte puis à vous connecter.">
                <input
                  type="email"
                  className={inputClass}
                  required
                  autoComplete="email"
                  value={form.email}
                  onChange={(e) => set('email', e.target.value)}
                />
              </Field>
              <Field label="Téléphone">
                <input
                  type="tel"
                  className={inputClass}
                  required
                  autoComplete="tel"
                  placeholder="+221 77 000 00 00"
                  value={form.phone}
                  onChange={(e) => set('phone', e.target.value)}
                />
              </Field>
            </fieldset>

            {/* Champ piège pour les robots : invisible pour les personnes. */}
            <div aria-hidden="true" className="absolute -left-[9999px]">
              <label>
                Site web
                <input
                  tabIndex={-1}
                  autoComplete="off"
                  value={form.website}
                  onChange={(e) => set('website', e.target.value)}
                />
              </label>
            </div>

            <ErrorBox error={error} />
            <Button type="submit" className="w-full py-2.5 text-base" disabled={busy}>
              {busy ? 'Envoi…' : 'Envoyer ma demande'}
            </Button>
            <p className="text-xs text-slate-500">
              Vos informations servent uniquement à vérifier votre officine et à vous contacter.
              Déjà inscrit ?{' '}
              <a className="text-pharvo-700 underline" href="#/">
                Se connecter
              </a>
            </p>
          </form>
        )}
      </div>
    </div>
  );
}
