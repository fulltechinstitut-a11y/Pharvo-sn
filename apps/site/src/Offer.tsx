import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { telHref, useContacts, whatsappHref } from './contacts';
import { BACKOFFICE_URL, PRICE_TAX_NOTE, SUPPORT_HOURS } from './content';
import {
  annualMonthlyEquivalent,
  annualSaving,
  COMPARISON,
  EXTRA_SEAT,
  formatXof,
  PLANS,
  SERVICES,
  SETUP_INCLUDES,
  type Billing,
  type Plan,
} from './pricing';

const btnPrimary =
  'inline-flex items-center justify-center rounded-full bg-brand-800 px-6 py-3 text-sm font-semibold text-white shadow-lg shadow-brand-900/20 transition hover:bg-brand-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-500';
const btnSecondary =
  'inline-flex items-center justify-center rounded-full border border-brand-200 bg-white px-6 py-3 text-sm font-semibold text-brand-800 transition hover:border-brand-600 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-500';
const fieldClass =
  'mt-1 w-full rounded-xl border border-brand-200 bg-white px-4 py-2.5 text-slate-900 outline-none focus:border-brand-600 focus:ring-2 focus:ring-brand-100';

function Container({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <div className={`mx-auto w-full max-w-6xl px-5 sm:px-8 ${className}`}>{children}</div>;
}

function Title({ eyebrow, title, text }: { eyebrow: string; title: string; text?: string }) {
  return (
    <div className="mx-auto max-w-2xl text-center">
      <p className="text-sm font-semibold uppercase tracking-wider text-accent-600">{eyebrow}</p>
      <h2 className="mt-2 text-3xl font-semibold tracking-tight text-brand-900 sm:text-4xl">
        {title}
      </h2>
      {text && <p className="mt-4 text-slate-600">{text}</p>}
    </div>
  );
}

/** Pastille « Bientôt » : une fonctionnalité en développement n'est jamais vendue comme disponible. */
export function SoonBadge() {
  return (
    <span className="ml-1.5 inline-flex items-center rounded-full bg-amber-50 px-2 py-0.5 align-middle text-[11px] font-semibold text-amber-700 ring-1 ring-amber-200">
      Bientôt
    </span>
  );
}

/** Page d'inscription en ligne (back-office), forfait pré-sélectionné. */
export function signupUrl(planId?: string): string {
  const base = BACKOFFICE_URL.endsWith('/') ? BACKOFFICE_URL.slice(0, -1) : BACKOFFICE_URL;
  return `${base}/#/inscription${planId ? `?forfait=${planId}` : ''}`;
}

/** Ouvre le formulaire des officines pionnières avec le forfait choisi. */
function choosePlan(planName: string) {
  window.dispatchEvent(new CustomEvent('pharvo:plan', { detail: planName }));
  document.getElementById('pionnieres-form')?.scrollIntoView?.({ behavior: 'smooth' });
}

// --- Tarifs ------------------------------------------------------------------------------------

export function Pricing() {
  const [billing, setBilling] = useState<Billing>('monthly');
  return (
    <section id="tarifs" className="bg-gradient-to-b from-white to-brand-50 py-20">
      <Container>
        <Title
          eyebrow="Tarifs"
          title="Une offre claire, sans frais par employé"
          text="Vous payez selon le nombre de postes qui travaillent en même temps. Créez autant de comptes que votre équipe en a besoin."
        />

        <div className="mt-10 flex flex-col items-center gap-3">
          <div
            role="radiogroup"
            aria-label="Période de facturation"
            className="inline-flex rounded-full bg-white p-1 shadow-sm ring-1 ring-brand-100"
          >
            {(
              [
                ['monthly', 'Mensuel'],
                ['annual', 'Annuel'],
              ] as const
            ).map(([value, label]) => (
              <button
                key={value}
                type="button"
                role="radio"
                aria-checked={billing === value}
                onClick={() => setBilling(value)}
                className={`rounded-full px-6 py-2 text-sm font-semibold transition ${
                  billing === value ? 'bg-brand-800 text-white shadow' : 'text-brand-800'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
          <p className="text-sm text-slate-600">
            <span className="font-semibold text-accent-600">2 mois offerts</span> avec l’abonnement
            annuel.
          </p>
        </div>

        <div className="mt-10 grid gap-5 md:grid-cols-2 xl:grid-cols-4">
          {PLANS.map((plan) => (
            <PlanCard key={plan.id} plan={plan} billing={billing} />
          ))}
        </div>

        <div className="mx-auto mt-8 max-w-3xl space-y-1 text-center text-xs text-slate-500">
          <p>
            Prix en francs CFA{PRICE_TAX_NOTE ? ` (${PRICE_TAX_NOTE})` : ''}. Paiement au début de
            chaque période ; l’annuel se règle en une fois. Aucun renouvellement sans votre accord.
          </p>
          <p>
            * Utilisateurs sans facturation individuelle, dans la limite d’un usage raisonnable. Les
            fonctions marquées « Bientôt » sont en développement et ne sont pas encore livrées.
          </p>
        </div>

        <TrialNotice />
      </Container>
    </section>
  );
}

function PlanCard({ plan, billing }: { plan: Plan; billing: Billing }) {
  const quote = plan.monthlyXof === null;
  const saving = annualSaving(plan);
  const equivalent = annualMonthlyEquivalent(plan);
  return (
    <article
      aria-labelledby={`plan-${plan.id}`}
      className={`relative flex flex-col rounded-3xl bg-white p-6 shadow-sm ${
        plan.recommended
          ? 'ring-2 ring-brand-700 xl:-translate-y-2 xl:shadow-xl'
          : 'ring-1 ring-brand-100'
      }`}
    >
      {plan.recommended && (
        <span className="bg-gradient-accent absolute -top-3 left-1/2 -translate-x-1/2 rounded-full px-4 py-1 text-xs font-semibold text-white shadow">
          Recommandé
        </span>
      )}
      <h3 id={`plan-${plan.id}`} className="text-sm font-bold tracking-widest text-brand-700">
        PHARVO {plan.name}
      </h3>
      <p className="mt-2 font-medium text-brand-900">{plan.tagline}</p>
      <p className="mt-1 text-sm text-slate-500">{plan.audience}</p>

      <div className="mt-5 min-h-[6.5rem]">
        {quote ? (
          <p className="text-3xl font-semibold text-brand-900">Sur devis</p>
        ) : billing === 'monthly' ? (
          <p>
            <span className="text-3xl font-semibold text-brand-900">
              {formatXof(plan.monthlyXof!)}
            </span>
            <span className="text-sm text-slate-500"> / mois</span>
          </p>
        ) : (
          <>
            <p>
              <span className="text-3xl font-semibold text-brand-900">
                {formatXof(plan.annualXof!)}
              </span>
              <span className="text-sm text-slate-500"> / an</span>
            </p>
            <p className="mt-1 text-sm font-semibold text-accent-600">
              2 mois offerts · {formatXof(saving!)} économisés
            </p>
            <p className="text-xs text-slate-500">soit environ {formatXof(equivalent!)} / mois</p>
          </>
        )}
        <p className="mt-2 text-sm font-medium text-slate-700">
          {plan.seats === null
            ? 'Postes selon vos besoins'
            : `Jusqu’à ${plan.seats} postes simultanés`}
        </p>
      </div>

      {plan.includesPrevious && (
        <p className="mt-4 text-sm font-semibold text-brand-900">{plan.includesPrevious}</p>
      )}
      <ul className="mt-3 flex-1 space-y-2.5 text-sm text-slate-700">
        {plan.features.map((f) => (
          <li key={f.label} className="flex gap-2.5">
            <span
              aria-hidden="true"
              className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-[10px] font-bold ${
                f.status === 'ok' ? 'bg-brand-50 text-brand-700' : 'bg-amber-50 text-amber-600'
              }`}
            >
              {f.status === 'ok' ? '✓' : '…'}
            </span>
            <span>
              {f.label}
              {f.status === 'soon' && <SoonBadge />}
            </span>
          </li>
        ))}
      </ul>
      {plan.monthlyXof === null ? (
        <button
          type="button"
          onClick={() => choosePlan(plan.name)}
          className={`mt-6 w-full ${btnSecondary}`}
        >
          {plan.cta}
        </button>
      ) : (
        <a
          href={signupUrl(plan.id)}
          className={`mt-6 w-full text-center ${plan.recommended ? btnPrimary : btnSecondary}`}
        >
          {plan.cta}
        </a>
      )}
    </article>
  );
}

function TrialNotice() {
  return (
    <div className="mx-auto mt-10 flex max-w-3xl flex-col items-center gap-3 rounded-3xl border border-dashed border-brand-200 bg-white p-6 text-center sm:flex-row sm:text-left">
      <div className="flex-1">
        <p className="font-semibold text-brand-900">Découverte gratuite de 15 jours</p>
        <p className="mt-1 text-sm text-slate-600">
          Toutes les fonctionnalités disponibles, sans engagement et sans paiement à l’inscription.
          L’équipe PHARVO vérifie votre officine, puis vous envoie par e-mail le lien pour créer
          votre compte.
        </p>
      </div>
      <a href={signupUrl()} className={btnPrimary}>
        Inscrire mon officine
      </a>
    </div>
  );
}

// --- Comparaison -------------------------------------------------------------------------------

export function Comparison() {
  return (
    <section aria-labelledby="comparaison" className="bg-brand-50 pb-20">
      <Container>
        <h2 id="comparaison" className="text-center text-2xl font-semibold text-brand-900">
          Comparer les forfaits
        </h2>
        <div className="mt-8 overflow-x-auto rounded-3xl bg-white shadow-sm ring-1 ring-brand-100">
          <table className="w-full min-w-[40rem] text-left text-sm">
            <thead>
              <tr className="border-b border-brand-100">
                <th
                  scope="col"
                  className="sticky left-0 bg-white px-5 py-4 font-semibold text-slate-500"
                >
                  <span className="sr-only">Critère</span>
                </th>
                {PLANS.map((p) => (
                  <th
                    key={p.id}
                    scope="col"
                    className={`px-4 py-4 text-center font-bold tracking-wide ${
                      p.recommended ? 'text-brand-800' : 'text-brand-900'
                    }`}
                  >
                    {p.name}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-brand-50">
              {COMPARISON.map((row) => (
                <tr key={row.label}>
                  <th
                    scope="row"
                    className="sticky left-0 bg-white px-5 py-3 font-medium text-slate-700"
                  >
                    {row.label}
                    {row.soon && <SoonBadge />}
                  </th>
                  {row.values.map((v, i) => (
                    <td key={PLANS[i]!.id} className="px-4 py-3 text-center text-slate-700">
                      {v === true ? (
                        <span className="font-bold text-brand-700" aria-label="Inclus">
                          ✓
                        </span>
                      ) : v === false ? (
                        <span className="text-slate-300" aria-label="Non inclus">
                          —
                        </span>
                      ) : (
                        v
                      )}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Container>
    </section>
  );
}

// --- Options et mise en service ----------------------------------------------------------------

export function Services() {
  return (
    <section aria-labelledby="options" className="py-20">
      <Container className="grid gap-6 lg:grid-cols-[1fr_1.4fr]">
        <div className="rounded-3xl bg-brand-900 p-8 text-white">
          <p className="text-sm font-semibold uppercase tracking-wider text-accent-400">Option</p>
          <h2 id="options" className="mt-2 text-2xl font-semibold">
            Poste supplémentaire
          </h2>
          <p className="mt-4 text-4xl font-semibold">
            {formatXof(EXTRA_SEAT.monthlyXof)}
            <span className="text-base font-normal text-brand-200"> / mois</span>
          </p>
          <p className="mt-1 text-brand-100">
            ou {formatXof(EXTRA_SEAT.annualXof)} / an, par poste
          </p>
          <p className="mt-6 text-sm text-brand-100">
            Un poste est un appareil de travail (ordinateur, tablette…) ouvert en même temps que les
            autres. Les employés, eux, ne sont jamais facturés : chacun a son compte personnel.
          </p>
        </div>
        <div className="rounded-3xl bg-white p-8 shadow-sm ring-1 ring-brand-100">
          <h2 className="text-2xl font-semibold text-brand-900">
            Mise en service et services complémentaires
          </h2>
          <dl className="mt-5 divide-y divide-brand-50">
            {SERVICES.map((s) => (
              <div key={s.label} className="flex items-baseline justify-between gap-4 py-3">
                <dt className="text-slate-700">{s.label}</dt>
                <dd className="shrink-0 font-semibold text-brand-900">{s.price}</dd>
              </div>
            ))}
          </dl>
          <p className="mt-5 text-sm font-semibold text-brand-900">
            La mise en service est réalisée avec vous par l’équipe PHARVO :
          </p>
          <ul className="mt-2 grid gap-1.5 text-sm text-slate-600 sm:grid-cols-2">
            {SETUP_INCLUDES.map((s) => (
              <li key={s} className="flex gap-2">
                <span aria-hidden="true" className="text-brand-700">
                  ✓
                </span>
                {s}
              </li>
            ))}
          </ul>
        </div>
      </Container>
    </section>
  );
}

// --- Support -------------------------------------------------------------------------------------

const SUPPORT_LEVELS = [
  {
    level: 'Critique',
    text: 'Impossible de vendre ou d’encaisser.',
    tone: 'bg-red-50 text-red-700',
  },
  {
    level: 'Important',
    text: 'Écart de caisse ou problème de stock.',
    tone: 'bg-amber-50 text-amber-700',
  },
  {
    level: 'Standard',
    text: 'Question d’utilisation, demande d’aide.',
    tone: 'bg-brand-50 text-brand-700',
  },
  {
    level: 'Évolution',
    text: 'Suggestion ou nouvelle fonctionnalité.',
    tone: 'bg-slate-100 text-slate-700',
  },
];

export function Support() {
  const contacts = useContacts();
  // Carte WhatsApp : lien Business s'il existe (comportement d'origine), sinon le numéro.
  const wa = contacts.whatsappUrl ?? whatsappHref(contacts);
  return (
    <section id="support" className="bg-brand-950 py-20 text-white">
      <Container>
        <div className="mx-auto max-w-2xl text-center">
          <p className="text-sm font-semibold uppercase tracking-wider text-accent-400">
            Support et accompagnement
          </p>
          <h2 className="mt-2 text-3xl font-semibold tracking-tight sm:text-4xl">
            Vous n’êtes jamais seul face à votre logiciel
          </h2>
          <p className="mt-4 text-brand-100">
            Notre équipe vous accompagne par WhatsApp, téléphone et assistance à distance.
          </p>
        </div>
        <div className="mt-12 grid gap-5 md:grid-cols-3">
          {wa && (
            <a
              href={wa}
              target="_blank"
              rel="noopener noreferrer"
              className="rounded-2xl bg-white/5 p-6 ring-1 ring-white/10 transition hover:bg-white/10"
            >
              <p className="font-semibold">WhatsApp</p>
              <p className="mt-2 text-sm text-brand-100">
                Écrivez-nous, même avec une photo d’écran.
              </p>
              <p className="mt-4 font-semibold text-accent-400">Ouvrir WhatsApp →</p>
            </a>
          )}
          {contacts.phone && (
            <a
              href={telHref(contacts.phone)}
              className="rounded-2xl bg-white/5 p-6 ring-1 ring-white/10 transition hover:bg-white/10"
            >
              <p className="font-semibold">Téléphone</p>
              <p className="mt-2 text-sm text-brand-100">Pour un échange direct avec l’équipe.</p>
              <p className="mt-4 font-semibold text-accent-400">{contacts.phone}</p>
            </a>
          )}
          {contacts.email && (
            <a
              href={`mailto:${contacts.email}`}
              className="rounded-2xl bg-white/5 p-6 ring-1 ring-white/10 transition hover:bg-white/10"
            >
              <p className="font-semibold">Assistance à distance et e-mail</p>
              <p className="mt-2 text-sm text-brand-100">
                Intervention sur votre poste, uniquement avec votre autorisation.
              </p>
              <p className="mt-4 break-all font-semibold text-accent-400">{contacts.email}</p>
            </a>
          )}
        </div>
        <div className="mt-10 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {SUPPORT_LEVELS.map((l) => (
            <div key={l.level} className="rounded-2xl bg-white p-4 text-slate-700">
              <span className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${l.tone}`}>
                {l.level}
              </span>
              <p className="mt-2 text-sm">{l.text}</p>
            </div>
          ))}
        </div>
        <p className="mt-6 text-center text-sm text-brand-200">
          {SUPPORT_HOURS
            ? `Horaires : ${SUPPORT_HOURS}. En dehors de ces horaires, signalez un incident critique par WhatsApp : il est traité en priorité dès la reprise.`
            : 'Les horaires du support sont communiqués à la mise en service. Un incident critique se signale par WhatsApp en précisant « CRITIQUE ».'}
        </p>
      </Container>
    </section>
  );
}

// --- Officines pionnières ---------------------------------------------------------------------

const PIONEER_BENEFITS = [
  'Diagnostic initial de vos besoins',
  'Installation et paramétrage',
  'Formation du gérant et de son équipe',
  'Accompagnement à la prise en main',
  'Assistance WhatsApp, téléphone et à distance',
  'Suivi pendant les trois premiers mois',
  'Tarif verrouillé 24 mois après l’activation payante*',
  'Frais de mise en service offerts',
];

const ROLLOUT = [
  { step: 'Pilote', text: '5 à 10 pharmacies à Saint-Louis' },
  { step: 'Ensuite', text: 'Dakar' },
  { step: 'Extension', text: 'Thiès et Touba' },
  { step: 'Puis', text: 'les autres régions, progressivement' },
];

const PLAN_CHOICES = [
  'DÉCOUVERTE',
  'COMPTOIR',
  'DISPENSATION',
  'GARDE',
  'RÉSEAU',
  'Je ne sais pas encore',
];

export function Pioneers() {
  return (
    <section id="pionnieres" className="py-20">
      <Container>
        <Title
          eyebrow="Programme de lancement"
          title="PHARVO Officines pionnières"
          text="30 pharmacies partenaires pour construire une nouvelle expérience de gestion d’officine au Sénégal."
        />
        <div className="mt-12 grid gap-8 lg:grid-cols-[1fr_1.2fr]">
          <div>
            <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-1">
              {PIONEER_BENEFITS.map((b) => (
                <li
                  key={b}
                  className="flex gap-3 rounded-2xl bg-brand-50 p-4 text-sm text-brand-900"
                >
                  <span aria-hidden="true" className="font-bold text-accent-600">
                    ✓
                  </span>
                  {b}
                </li>
              ))}
            </ul>
            <ol className="mt-8 grid gap-3 sm:grid-cols-2">
              {ROLLOUT.map((r, i) => (
                <li key={r.step} className="rounded-2xl border border-brand-100 p-4">
                  <span className="bg-gradient-accent inline-flex h-7 w-7 items-center justify-center rounded-full text-xs font-semibold text-white">
                    {i + 1}
                  </span>
                  <p className="mt-2 text-sm font-semibold text-brand-900">{r.step}</p>
                  <p className="text-sm text-slate-600">{r.text}</p>
                </li>
              ))}
            </ol>
            <p className="mt-4 text-xs text-slate-500">
              * Selon les conditions du contrat. Offre limitée aux 30 premières pharmacies
              partenaires.
            </p>
          </div>
          <PioneerForm />
        </div>
      </Container>
    </section>
  );
}

function PioneerForm() {
  const contacts = useContacts();
  const [plan, setPlan] = useState('Je ne sais pas encore');
  const [sent, setSent] = useState<'whatsapp' | 'email' | null>(null);

  // Un bouton « Choisir … » d'une carte tarifaire pré-sélectionne le forfait.
  useEffect(() => {
    const onPlan = (e: Event) => {
      const name = (e as CustomEvent<string>).detail;
      if (PLAN_CHOICES.includes(name)) setPlan(name);
    };
    window.addEventListener('pharvo:plan', onPlan);
    return () => window.removeEventListener('pharvo:plan', onPlan);
  }, []);

  const compose = (form: HTMLFormElement) => {
    const data = new FormData(form);
    const v = (k: string) => String(data.get(k) ?? '').trim();
    const lines = [
      'Candidature PHARVO — Officines pionnières',
      `Pharmacie : ${v('pharmacie')}`,
      `Responsable : ${v('responsable')}`,
      `Ville : ${v('ville')}`,
      `Téléphone : ${v('telephone')}`,
      `E-mail : ${v('email') || '—'}`,
      `Postes de travail : ${v('postes') || '—'}`,
      `Besoin principal : ${v('besoin') || '—'}`,
      `Forfait envisagé : ${plan}`,
      '',
      v('message'),
    ];
    return { subject: `Candidature pionnière — ${v('pharmacie')}`, body: lines.join('\n').trim() };
  };

  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const channel = ((e.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null)
      ?.value as 'whatsapp' | 'email' | undefined;
    const { subject, body } = compose(e.currentTarget);
    if (channel === 'email') {
      window.location.href = `mailto:${contacts.email ?? ''}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
      setSent('email');
    } else {
      window.open(whatsappHref(contacts, body) ?? 'https://wa.me/', '_blank', 'noopener');
      setSent('whatsapp');
    }
  };

  return (
    <form
      id="pionnieres-form"
      onSubmit={submit}
      aria-label="Candidature officine pionnière"
      className="grid scroll-mt-24 gap-4 rounded-3xl bg-white p-6 shadow-sm ring-1 ring-brand-100 sm:p-8"
    >
      <h3 className="text-xl font-semibold text-brand-900">Devenir une pharmacie pionnière</h3>
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="text-sm font-medium text-brand-900">
          Nom de la pharmacie
          <input name="pharmacie" required className={fieldClass} />
        </label>
        <label className="text-sm font-medium text-brand-900">
          Titulaire ou responsable
          <input name="responsable" required autoComplete="name" className={fieldClass} />
        </label>
        <label className="text-sm font-medium text-brand-900">
          Ville
          <input name="ville" required defaultValue="Saint-Louis" className={fieldClass} />
        </label>
        <label className="text-sm font-medium text-brand-900">
          Téléphone
          <input
            name="telephone"
            type="tel"
            required
            autoComplete="tel"
            placeholder="ex. 77 123 45 67"
            className={fieldClass}
          />
        </label>
        <label className="text-sm font-medium text-brand-900">
          E-mail (facultatif)
          <input name="email" type="email" autoComplete="email" className={fieldClass} />
        </label>
        <label className="text-sm font-medium text-brand-900">
          Nombre de postes de travail
          <input name="postes" inputMode="numeric" placeholder="ex. 3" className={fieldClass} />
        </label>
        <label className="text-sm font-medium text-brand-900">
          Besoin principal
          <select name="besoin" className={fieldClass} defaultValue="">
            <option value="">Choisir…</option>
            <option>Maîtriser la caisse et les écarts</option>
            <option>Suivre le stock et les péremptions</option>
            <option>Organiser les équipes et les droits</option>
            <option>Avoir des chiffres fiables</option>
            <option>Plusieurs officines</option>
          </select>
        </label>
        <label className="text-sm font-medium text-brand-900">
          Forfait envisagé
          <select
            name="forfait"
            className={fieldClass}
            value={plan}
            onChange={(e) => setPlan(e.target.value)}
          >
            {PLAN_CHOICES.map((p) => (
              <option key={p}>{p}</option>
            ))}
          </select>
        </label>
      </div>
      <label className="text-sm font-medium text-brand-900">
        Message (facultatif)
        <textarea name="message" rows={3} className={fieldClass} />
      </label>
      <div className="flex flex-col gap-3 sm:flex-row">
        <button type="submit" value="whatsapp" className={`${btnPrimary} flex-1`}>
          Envoyer par WhatsApp
        </button>
        <button type="submit" value="email" className={`${btnSecondary} flex-1`}>
          Envoyer par e-mail
        </button>
      </div>
      <p className="text-xs text-slate-500">
        Votre candidature s’ouvre pré-remplie dans WhatsApp ou votre messagerie : vérifiez-la puis
        envoyez-la. Aucun compte n’est créé automatiquement ; nous vous recontactons.
      </p>
      {sent && (
        <p role="status" className="text-sm font-medium text-brand-700">
          {sent === 'whatsapp'
            ? 'WhatsApp s’est ouvert avec votre candidature : il ne reste qu’à l’envoyer.'
            : 'Votre messagerie s’est ouverte avec votre candidature : il ne reste qu’à l’envoyer.'}
        </p>
      )}
    </form>
  );
}

// --- Conditions --------------------------------------------------------------------------------

const LEGAL_DOCS = [
  'Conditions générales d’utilisation',
  'Conditions générales de vente',
  'Politique de confidentialité',
  'Sauvegarde et conservation des données',
  'Conditions de résiliation',
  'Conditions de l’offre de lancement',
];

const COMMERCIAL_RULES = [
  'Paiement mensuel au début de chaque période ; paiement annuel en une fois.',
  'Aucun renouvellement automatique sans votre accord explicite.',
  'Aucune modification de prix pendant une période déjà payée.',
  'Changement de forfait selon les conditions du contrat.',
  'Vos données restent exportables selon les conditions du contrat.',
];

export function Legal() {
  return (
    <section id="conditions" aria-labelledby="conditions-titre" className="bg-brand-50 py-16">
      <Container className="grid gap-8 md:grid-cols-2">
        <div>
          <h2 id="conditions-titre" className="text-xl font-semibold text-brand-900">
            Nos engagements commerciaux
          </h2>
          <ul className="mt-4 space-y-2 text-sm text-slate-700">
            {COMMERCIAL_RULES.map((r) => (
              <li key={r} className="flex gap-2">
                <span aria-hidden="true" className="text-brand-700">
                  ✓
                </span>
                {r}
              </li>
            ))}
          </ul>
        </div>
        <div>
          <h2 className="text-xl font-semibold text-brand-900">Documents contractuels</h2>
          <ul className="mt-4 grid gap-2 text-sm text-slate-700 sm:grid-cols-2">
            {LEGAL_DOCS.map((d) => (
              <li key={d} className="rounded-xl bg-white px-4 py-2.5 ring-1 ring-brand-100">
                {d}
              </li>
            ))}
          </ul>
          <p className="mt-3 text-xs text-slate-500">
            En cours de rédaction et de validation juridique ; remis avec le contrat. Les règles
            relatives aux ordonnances, aux données de santé et aux produits réglementés sont en
            cours de vérification avec un pharmacien référent.
          </p>
        </div>
      </Container>
    </section>
  );
}
