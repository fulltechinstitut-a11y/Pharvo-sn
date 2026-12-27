import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { AboutPage, DevLinks } from './About';
import { useContacts } from './contacts';
import {
  ABOUT_PATH,
  BACKOFFICE_URL,
  DEV_TEAM,
  FAQ,
  MODULES,
  NAV,
  PILLARS,
  ROTATING_WORDS,
  SECURITY,
  SLOGAN,
  STATS,
  TAGLINE,
} from './content';
import {
  Comparison,
  Legal,
  Pioneers,
  Pricing,
  Services,
  SoonBadge,
  Support,
  signupUrl,
} from './Offer';
import { HandoverPreview, JournalPreview, SessionPreview } from './Visuals';
import { WhatsAppButton } from './WhatsAppButton';

/** Page affichée : l'accueil (une seule page à sections) ou la page À propos. */
export const isAboutPage = () => window.location.pathname.replace(/\/+$/, '') === ABOUT_PATH;

const btnPrimary =
  'inline-flex items-center justify-center rounded-full bg-brand-800 px-6 py-3 text-sm font-semibold text-white shadow-lg shadow-brand-900/20 transition hover:bg-brand-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-500';
const btnSecondary =
  'inline-flex items-center justify-center rounded-full border border-brand-200 bg-white px-6 py-3 text-sm font-semibold text-brand-800 transition hover:border-brand-600 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-500';

function Container({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <div className={`mx-auto w-full max-w-6xl px-5 sm:px-8 ${className}`}>{children}</div>;
}

function SectionTitle({
  eyebrow,
  title,
  text,
  light = false,
}: {
  eyebrow: string;
  title: string;
  text?: string;
  light?: boolean;
}) {
  return (
    <div className="mx-auto max-w-2xl text-center">
      <p
        className={`text-sm font-semibold uppercase tracking-wider ${light ? 'text-accent-400' : 'text-accent-600'}`}
      >
        {eyebrow}
      </p>
      <h2
        className={`mt-2 text-3xl font-semibold tracking-tight sm:text-4xl ${light ? 'text-white' : 'text-brand-900'}`}
      >
        {title}
      </h2>
      {text && <p className={`mt-4 ${light ? 'text-brand-100' : 'text-slate-600'}`}>{text}</p>}
    </div>
  );
}

function Header() {
  const [open, setOpen] = useState(false);
  const here = isAboutPage() ? ABOUT_PATH : null;
  return (
    <header className="sticky top-0 z-30 border-b border-brand-100/70 bg-white/90 backdrop-blur">
      <Container className="flex h-16 items-center justify-between gap-6">
        <a href="/#top" className="flex items-center" aria-label="PHARVO, accueil">
          <img src="/logo.png" alt="PHARVO" className="h-12 w-auto" />
        </a>
        <nav aria-label="Navigation principale" className="hidden lg:block">
          <ul className="flex gap-7 text-sm font-medium text-slate-700">
            {NAV.map((n) => (
              <li key={n.href}>
                <a
                  href={n.href}
                  aria-current={n.href === here ? 'page' : undefined}
                  className={`hover:text-brand-700 ${n.href === here ? 'text-brand-800 underline decoration-accent-500 decoration-2 underline-offset-8' : ''}`}
                >
                  {n.label}
                </a>
              </li>
            ))}
          </ul>
        </nav>
        <div className="hidden items-center gap-3 lg:flex">
          <a href={BACKOFFICE_URL} className="text-sm font-semibold text-brand-800 hover:underline">
            Se connecter
          </a>
          <a href="/#contact" className={btnPrimary}>
            Demander une démo
          </a>
        </div>
        <button
          type="button"
          className="rounded-lg p-2 text-brand-800 lg:hidden"
          aria-expanded={open}
          aria-controls="menu-mobile"
          onClick={() => setOpen((o) => !o)}
        >
          <span className="sr-only">{open ? 'Fermer le menu' : 'Ouvrir le menu'}</span>
          <svg width="24" height="24" viewBox="0 0 24 24" aria-hidden="true">
            <path
              d={open ? 'M6 6l12 12M18 6L6 18' : 'M4 7h16M4 12h16M4 17h16'}
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
            />
          </svg>
        </button>
      </Container>
      {open && (
        <nav id="menu-mobile" aria-label="Navigation mobile" className="border-t lg:hidden">
          <Container className="flex flex-col gap-1 py-4">
            {NAV.map((n) => (
              <a
                key={n.href}
                href={n.href}
                aria-current={n.href === here ? 'page' : undefined}
                onClick={() => setOpen(false)}
                className="rounded-lg px-3 py-2 font-medium text-slate-700 hover:bg-brand-50"
              >
                {n.label}
              </a>
            ))}
            <a href={BACKOFFICE_URL} className="px-3 py-2 font-semibold text-brand-800">
              Se connecter
            </a>
            <a href="/#contact" onClick={() => setOpen(false)} className={`${btnPrimary} mt-2`}>
              Demander une démo
            </a>
          </Container>
        </nav>
      )}
    </header>
  );
}

function RotatingWord() {
  const [i, setI] = useState(0);
  useEffect(() => {
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    const id = window.setInterval(() => setI((n) => (n + 1) % ROTATING_WORDS.length), 2600);
    return () => window.clearInterval(id);
  }, []);
  return (
    <span key={i} className="text-gradient word-in inline-block pb-1">
      {ROTATING_WORDS[i]}
    </span>
  );
}

function Hero() {
  return (
    <section id="top" className="relative overflow-hidden bg-gradient-to-b from-brand-50 to-white">
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -top-40 right-[-10%] h-[28rem] w-[60rem] rounded-[50%] border-t-[10px] border-accent-400/60"
      />
      <Container className="grid grid-cols-[minmax(0,1fr)] items-center gap-14 py-16 lg:grid-cols-2 lg:py-24">
        <div>
          <p className="inline-flex items-center gap-2 rounded-full bg-white px-3 py-1 text-sm font-medium text-brand-700 shadow-sm ring-1 ring-brand-100">
            <span className="bg-gradient-accent h-2 w-2 rounded-full" aria-hidden="true" />
            Pilote en préparation à Saint-Louis
          </p>
          <h1 className="mt-6 text-4xl font-semibold leading-tight tracking-tight text-brand-900 sm:text-5xl lg:text-7xl">
            <span className="sr-only">Chaque chiffre a une origine.</span>
            <span aria-hidden="true" className="block">
              <RotatingWord />
            </span>
            <span aria-hidden="true">a une origine.</span>
          </h1>
          <p className="mt-6 max-w-xl text-xl font-semibold text-brand-800">{SLOGAN}</p>
          <p className="mt-3 max-w-xl text-lg text-slate-600">
            Le logiciel de gestion et de pilotage d’officine pensé pour le Sénégal : ventes, caisse,
            stock par lots, équipes et traçabilité réunis dans un environnement simple, avec une
            équipe qui vous accompagne.
          </p>
          <div className="mt-8 flex flex-wrap gap-3">
            <a href="#tarifs" className={btnPrimary}>
              Voir les forfaits
            </a>
            <a href={signupUrl()} className={btnSecondary}>
              Essai gratuit 15 jours
            </a>
          </div>
          <p className="mt-6 text-sm italic text-brand-700">{TAGLINE}</p>
        </div>
        <SessionPreview />
      </Container>
    </section>
  );
}

function Modules() {
  const [active, setActive] = useState(MODULES[0]!.id);
  const mod = MODULES.find((m) => m.id === active) ?? MODULES[0]!;
  return (
    <section id="modules" className="py-20">
      <Container>
        <SectionTitle
          eyebrow="Fonctionnalités"
          title="Que souhaitez-vous maîtriser ?"
          text="Un seul outil pour la caisse, les paiements, le stock, les équipes et le pilotage de votre officine. Chaque fonction indique si elle est déjà disponible ou en développement."
        />
        <div
          role="tablist"
          aria-label="Fonctionnalités"
          className="mt-10 flex flex-wrap justify-center gap-2"
        >
          {MODULES.map((m) => (
            <button
              key={m.id}
              type="button"
              role="tab"
              id={`tab-${m.id}`}
              aria-selected={m.id === active}
              aria-controls={`panel-${m.id}`}
              onClick={() => setActive(m.id)}
              className={`rounded-full px-5 py-2 text-sm font-semibold transition ${
                m.id === active
                  ? 'bg-brand-800 text-white shadow'
                  : 'bg-brand-50 text-brand-800 hover:bg-brand-100'
              }`}
            >
              {m.tab}
            </button>
          ))}
        </div>
        <div
          role="tabpanel"
          id={`panel-${mod.id}`}
          aria-labelledby={`tab-${mod.id}`}
          className="mt-8 grid gap-8 rounded-3xl border border-brand-100 bg-white p-8 shadow-sm md:grid-cols-[1.6fr_1fr] md:p-10"
        >
          <div>
            <p className="mb-2">
              {mod.status === 'ok' ? (
                <span className="rounded-full bg-brand-50 px-2.5 py-0.5 text-xs font-semibold text-brand-700 ring-1 ring-brand-100">
                  Disponible
                </span>
              ) : (
                <SoonBadge />
              )}
            </p>
            <h3 className="text-2xl font-semibold text-brand-900">{mod.title}</h3>
            <ul className="mt-6 space-y-4">
              {mod.points.map((p) => (
                <li key={p} className="flex gap-3 text-slate-700">
                  <span
                    aria-hidden="true"
                    className="mt-1 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-brand-50 text-xs font-bold text-brand-700"
                  >
                    ✓
                  </span>
                  {p}
                </li>
              ))}
            </ul>
          </div>
          <div className="flex flex-col justify-center rounded-2xl bg-brand-900 p-8 text-white">
            <p className="text-gradient text-5xl font-semibold">{mod.highlight.value}</p>
            <p className="mt-3 text-brand-100">{mod.highlight.label}</p>
          </div>
        </div>
      </Container>
    </section>
  );
}

function Stats() {
  return (
    <section className="bg-brand-900 py-16 text-white">
      <Container>
        <p className="mx-auto max-w-3xl text-center text-xl text-brand-100">
          Les officines fonctionnent en continu, avec plusieurs équipes sur la même caisse. PHARVO
          est construit pour cette réalité.
        </p>
        <dl className="mt-12 grid gap-8 sm:grid-cols-2 lg:grid-cols-4">
          {STATS.map((s) => (
            <div key={s.label} className="flex flex-col border-l-2 border-accent-500 pl-5">
              <dt className="text-sm text-brand-200">{s.label}</dt>
              <dd className="order-first text-4xl font-semibold text-white">{s.value}</dd>
            </div>
          ))}
        </dl>
      </Container>
    </section>
  );
}

function Pillars() {
  const visuals = [<HandoverPreview key="h" />, <JournalPreview key="j" />];
  return (
    <section id="caisse" className="py-20">
      <Container className="space-y-20">
        {PILLARS.map((p, i) => (
          <div key={p.title} className="grid items-center gap-10 lg:grid-cols-2">
            <div className={i % 2 === 1 ? 'lg:order-2' : ''}>
              <p className="text-sm font-semibold uppercase tracking-wider text-accent-600">
                {p.eyebrow}
              </p>
              <h2 className="mt-2 text-3xl font-semibold tracking-tight text-brand-900">
                {p.title}
              </h2>
              <p className="mt-4 text-lg text-slate-600">{p.text}</p>
              <a
                href={p.href}
                className="mt-6 inline-flex font-semibold text-brand-700 hover:underline"
              >
                {p.cta} →
              </a>
            </div>
            {visuals[i]}
          </div>
        ))}
      </Container>
    </section>
  );
}

function Security() {
  return (
    <section id="securite" className="bg-brand-950 py-20">
      <Container>
        <SectionTitle
          light
          eyebrow="Sécurité"
          title="La tranquillité d’esprit, jour et nuit"
          text="Vos données et vos encaissements sont protégés à chaque étape, de la connexion au journal des opérations."
        />
        <div className="mt-12 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {SECURITY.map((s) => (
            <div key={s.title} className="rounded-2xl bg-white/5 p-6 ring-1 ring-white/10">
              <h3 className="font-semibold text-white">{s.title}</h3>
              <p className="mt-2 text-sm leading-relaxed text-brand-100">{s.text}</p>
            </div>
          ))}
        </div>
      </Container>
    </section>
  );
}

function Faq() {
  return (
    <section id="faq" className="bg-brand-50 py-20">
      <Container className="max-w-3xl">
        <SectionTitle eyebrow="Questions fréquentes" title="Vous vous demandez peut-être…" />
        <div className="mt-10 space-y-3">
          {FAQ.map((f) => (
            <details key={f.q} className="group rounded-2xl bg-white p-5 shadow-sm">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-4 font-semibold text-brand-900">
                {f.q}
                <span
                  aria-hidden="true"
                  className="text-xl text-accent-600 transition group-open:rotate-45"
                >
                  +
                </span>
              </summary>
              <p className="mt-3 text-slate-600">{f.a}</p>
            </details>
          ))}
        </div>
      </Container>
    </section>
  );
}

const fieldClass =
  'mt-1 w-full rounded-xl border border-brand-200 bg-white px-4 py-2.5 text-slate-900 outline-none focus:border-brand-600 focus:ring-2 focus:ring-brand-100';

function Contact() {
  const [sent, setSent] = useState(false);
  const CONTACT_EMAIL = useContacts().email;

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    const get = (k: string) => String(data.get(k) ?? '').trim();
    const body = [
      `Nom : ${get('nom')}`,
      `Officine : ${get('officine')}`,
      `Ville : ${get('ville')}`,
      `Téléphone : ${get('telephone')}`,
      '',
      get('message'),
    ].join('\n');
    const subject = `Demande de démo PHARVO — ${get('officine')}`;
    window.location.href = `mailto:${CONTACT_EMAIL}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
    setSent(true);
  }

  return (
    <section id="contact" className="py-20">
      <Container>
        <div className="grid overflow-hidden rounded-[2rem] bg-brand-900 lg:grid-cols-2">
          <div className="relative overflow-hidden p-10 text-white sm:p-14">
            <div
              aria-hidden="true"
              className="absolute -right-24 -top-24 h-64 w-64 rounded-full border-[10px] border-accent-500/50"
            />
            <h2 className="text-3xl font-semibold tracking-tight sm:text-4xl">
              Voyons ensemble ce que PHARVO change pour votre officine.
            </h2>
            <p className="mt-4 text-brand-100">
              Une démonstration de 30 minutes, sur vos cas réels : relève d’équipe, paiements mobile
              money, gestion des lots.
            </p>
            <p className="mt-8 text-sm italic text-accent-400">{TAGLINE}</p>
          </div>
          <div className="bg-white p-10 sm:p-14">
            {CONTACT_EMAIL ? (
              <form onSubmit={submit} className="grid gap-4" aria-label="Demande de démo">
                <div className="grid gap-4 sm:grid-cols-2">
                  <label className="text-sm font-medium text-brand-900">
                    Nom
                    <input name="nom" required autoComplete="name" className={fieldClass} />
                  </label>
                  <label className="text-sm font-medium text-brand-900">
                    Téléphone
                    <input
                      name="telephone"
                      type="tel"
                      required
                      autoComplete="tel"
                      className={fieldClass}
                    />
                  </label>
                </div>
                <div className="grid gap-4 sm:grid-cols-2">
                  <label className="text-sm font-medium text-brand-900">
                    Officine
                    <input name="officine" required className={fieldClass} />
                  </label>
                  <label className="text-sm font-medium text-brand-900">
                    Ville
                    <input name="ville" defaultValue="Saint-Louis" className={fieldClass} />
                  </label>
                </div>
                <label className="text-sm font-medium text-brand-900">
                  Message (facultatif)
                  <textarea name="message" rows={3} className={fieldClass} />
                </label>
                <button type="submit" className={btnPrimary}>
                  Demander une démo
                </button>
                {sent && (
                  <p role="status" className="text-sm text-brand-700">
                    Votre messagerie s’est ouverte avec la demande pré-remplie : il ne reste qu’à
                    l’envoyer.
                  </p>
                )}
              </form>
            ) : (
              <div role="note" className="flex h-full flex-col justify-center">
                <h3 className="text-xl font-semibold text-brand-900">Prise de contact</h3>
                <p className="mt-3 text-slate-600">
                  Les coordonnées de contact seront publiées à l’ouverture du programme pilote.
                </p>
              </div>
            )}
          </div>
        </div>
      </Container>
    </section>
  );
}

function Footer() {
  return (
    <footer className="border-t border-brand-100 pb-28 pt-12">
      <Container className="flex flex-col gap-8 md:flex-row md:items-center md:justify-between">
        <div>
          <img src="/logo.png" alt="PHARVO" className="h-14 w-auto" />
          <p className="mt-2 max-w-xs text-sm text-slate-500">
            Logiciel de gestion d’officine pour le Sénégal.
          </p>
        </div>
        <nav aria-label="Pied de page">
          <ul className="flex flex-wrap gap-x-6 gap-y-2 text-sm text-slate-600">
            {NAV.map((n) => (
              <li key={n.href}>
                <a href={n.href} className="hover:text-brand-700">
                  {n.label}
                </a>
              </li>
            ))}
            <li>
              <a href="/#conditions" className="hover:text-brand-700">
                Conditions
              </a>
            </li>
            <li>
              <a href={BACKOFFICE_URL} className="hover:text-brand-700">
                Se connecter
              </a>
            </li>
          </ul>
        </nav>
        <p className="text-sm text-slate-500">© {new Date().getFullYear()} PHARVO</p>
      </Container>
      <Container className="mt-10">
        <div className="flex flex-col gap-4 border-t border-brand-100 pt-8 md:flex-row md:items-center md:justify-between">
          <div>
            <h2 className="text-xs font-semibold uppercase tracking-wider text-brand-800">
              Développement &amp; partenaires
            </h2>
            <p className="mt-1 text-sm text-slate-500">Conçu et développé avec {DEV_TEAM.name}.</p>
          </div>
          <nav aria-label="Développement et partenaires">
            <DevLinks dark />
          </nav>
        </div>
      </Container>
    </footer>
  );
}

/** À l'arrivée sur /#section (depuis la page À propos), défile jusqu'à la section. */
function useInitialAnchor() {
  useEffect(() => {
    const id = decodeURIComponent(window.location.hash.slice(1));
    if (!id || id.startsWith('/')) return;
    window.requestAnimationFrame(() => document.getElementById(id)?.scrollIntoView?.());
  }, []);
}

export function App() {
  const about = isAboutPage();
  useInitialAnchor();
  useEffect(() => {
    if (about) document.title = 'À propos — PHARVO, logiciel de gestion d’officine au Sénégal';
  }, [about]);
  return (
    <>
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-50 focus:rounded-lg focus:bg-white focus:px-4 focus:py-2"
      >
        Aller au contenu
      </a>
      <Header />
      <main id="main" className="font-sans text-slate-900">
        {about ? <AboutPage /> : <Home />}
      </main>
      <Footer />
      <WhatsAppButton />
    </>
  );
}

function Home() {
  return (
    <>
      <Hero />
      <Modules />
      <Stats />
      <Pillars />
      <Security />
      <Pricing />
      <Comparison />
      <Services />
      <Support />
      <Pioneers />
      <Faq />
      <Contact />
      <Legal />
    </>
  );
}
