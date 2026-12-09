import { PLAN_KEYS, PLAN_LABELS, PLAN_SEATS, TRIAL_DAYS, type PlanKey } from '@pharvo/domain';
import { useState, type FormEvent } from 'react';
import { ApiError } from '../api';
import { Button, ErrorBox, Field, inputClass } from '../ui';

const PRICES: Record<PlanKey, string> = {
  comptoir: '12 500 F / mois',
  dispensation: '24 900 F / mois',
  garde: '39 900 F / mois',
  reseau: 'Sur devis',
};

interface Form {
  pharmacyName: string;
  city: string;
  address: string;
  ownerFullName: string;
  email: string;
  phone: string;
  ownerLogin: string;
  plan: PlanKey;
  message: string;
  website: string;
}

/** Suggestion d'identifiant à partir du nom : « Awa Diop » → « awa.diop ». */
export function suggestLogin(fullName: string): string {
  return fullName
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '.')
    .replace(/^\.+|\.+$/g, '')
    .slice(0, 40);
}

/**
 * Inscription d'une officine (ADR-0010) : la demande est vérifiée par l'équipe PHARVO, qui
 * remet ensuite les accès au titulaire. L'essai gratuit démarre à la validation.
 */
export function SignupPage() {
  const initialPlan = new URLSearchParams(window.location.hash.split('?')[1] ?? '').get('forfait');
  const [form, setForm] = useState<Form>({
    pharmacyName: '',
    city: '',
    address: '',
    ownerFullName: '',
    email: '',
    phone: '',
    ownerLogin: '',
    plan: PLAN_KEYS.includes(initialPlan as PlanKey) ? (initialPlan as PlanKey) : 'dispensation',
    message: '',
    website: '',
  });
  const [loginTouched, setLoginTouched] = useState(false);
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
          address: form.address || null,
          message: form.message || null,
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
            <h1 className="text-xl font-semibold">Demande envoyée</h1>
            <p className="text-slate-700">
              Merci. L’équipe PHARVO vérifie votre officine, puis vous contacte par téléphone ou par
              e-mail pour vous remettre vos accès.
            </p>
            <p className="text-slate-700">
              Votre essai gratuit de {TRIAL_DAYS} jours démarre le jour où vos accès sont activés.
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
            <div>
              <h1 className="text-xl font-semibold sm:text-2xl">Inscrire mon officine</h1>
              <p className="mt-1 text-sm text-slate-600">
                Essai gratuit de {TRIAL_DAYS} jours, toutes les fonctionnalités disponibles. Votre
                demande est vérifiée par l’équipe PHARVO avant l’ouverture de vos accès : aucun
                paiement n’est demandé maintenant.
              </p>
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
              <div className="sm:col-span-2">
                <Field label="Adresse (facultatif)">
                  <input
                    className={inputClass}
                    maxLength={200}
                    value={form.address}
                    onChange={(e) => set('address', e.target.value)}
                  />
                </Field>
              </div>
            </fieldset>

            <fieldset className="grid gap-4 sm:grid-cols-2">
              <legend className="mb-2 font-medium">Le titulaire</legend>
              <Field label="Nom complet">
                <input
                  className={inputClass}
                  required
                  minLength={3}
                  maxLength={120}
                  value={form.ownerFullName}
                  onChange={(e) => {
                    set('ownerFullName', e.target.value);
                    if (!loginTouched) set('ownerLogin', suggestLogin(e.target.value));
                  }}
                />
              </Field>
              <Field
                label="Identifiant de connexion souhaité"
                hint="Lettres minuscules, chiffres, point ou tiret. Ex. awa.diop"
              >
                <input
                  className={inputClass}
                  required
                  pattern="[a-z0-9][a-z0-9._\-]{2,39}"
                  value={form.ownerLogin}
                  onChange={(e) => {
                    setLoginTouched(true);
                    set('ownerLogin', e.target.value.toLowerCase());
                  }}
                />
              </Field>
              <Field label="E-mail">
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

            <fieldset>
              <legend className="mb-2 font-medium">Forfait envisagé après l’essai</legend>
              <div className="grid gap-2 sm:grid-cols-2">
                {PLAN_KEYS.map((p) => (
                  <label
                    key={p}
                    className={`flex cursor-pointer items-start gap-3 rounded-md p-3 ring-1 ${
                      form.plan === p ? 'bg-pharvo-50 ring-pharvo-600' : 'ring-slate-200'
                    }`}
                  >
                    <input
                      type="radio"
                      name="plan"
                      className="mt-1"
                      checked={form.plan === p}
                      onChange={() => set('plan', p)}
                    />
                    <span>
                      <span className="block text-sm font-semibold">{PLAN_LABELS[p]}</span>
                      <span className="block text-xs text-slate-600">
                        {PRICES[p]}
                        {PLAN_SEATS[p] ? ` · ${PLAN_SEATS[p]} postes simultanés` : ''}
                      </span>
                    </span>
                  </label>
                ))}
              </div>
              <p className="mt-2 text-xs text-slate-500">
                Pendant l’essai, toutes les fonctionnalités sont accessibles. Vous confirmerez votre
                forfait avant la fin de l’essai.
              </p>
            </fieldset>

            <Field label="Message (facultatif)">
              <textarea
                className={inputClass}
                rows={3}
                maxLength={1000}
                value={form.message}
                onChange={(e) => set('message', e.target.value)}
              />
            </Field>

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
