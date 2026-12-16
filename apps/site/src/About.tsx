import type { ReactNode } from 'react';
import { telHref, useContacts, whatsappHref, type SiteContacts } from './contacts';
import { DEV_TEAM, TAGLINE } from './content';
import {
  FacebookIcon,
  GlobeIcon,
  InstagramIcon,
  LinkedInIcon,
  MailIcon,
  PhoneIcon,
  PinIcon,
  TikTokIcon,
  WhatsAppIcon,
  YouTubeIcon,
} from './Icons';

/**
 * Page institutionnelle « À propos ». Le contenu reprend uniquement des éléments vérifiés :
 * PRD et cahier des charges PHARVO (problème, vision, promesse, gouvernance, pilote à
 * Saint-Louis) et coordonnées publiques saisies dans l'administration. Aucun nom de membre de
 * l'équipe n'est publié tant qu'il n'a pas été validé ; aucune date ni chiffre n'est inventé.
 */

function Container({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <div className={`mx-auto w-full max-w-6xl px-5 sm:px-8 ${className}`}>{children}</div>;
}

function Eyebrow({ children, light = false }: { children: ReactNode; light?: boolean }) {
  return (
    <p
      className={`text-sm font-semibold uppercase tracking-wider ${light ? 'text-accent-400' : 'text-accent-600'}`}
    >
      {children}
    </p>
  );
}

const PROBLEMS = [
  {
    title: 'Des relais d’équipe sans responsable clair',
    text: 'Les officines fonctionnent souvent en continu, avec des équipes du matin, du soir et de la nuit sur la même caisse. Au relais, on ne sait plus qui a encaissé quoi, ni quand un écart est apparu.',
  },
  {
    title: 'Des soldes modifiés sans trace',
    text: 'Quand un solde de caisse ou de stock se corrige directement, toute investigation devient impossible.',
  },
  {
    title: 'Des paiements qui se multiplient',
    text: 'Espèces, Wave, Orange Money, carte, crédit, tiers payant : sans rapprochement séparé, les écarts se mélangent.',
  },
  {
    title: 'Des coupures qui interrompent la vente',
    text: 'Les coupures Internet et électriques arrêtent les ventes ou provoquent pertes et doublons.',
  },
];

const VALUE = [
  {
    before: 'Un montant affiché',
    after: 'Le montant, sa formule et la liste des opérations qui le composent',
  },
  {
    before: 'Des soldes modifiables',
    after: 'Des soldes calculés à partir d’un journal où rien ne s’efface',
  },
  {
    before: 'Une ouverture et une clôture uniques par jour',
    after: 'Une caisse ouverte H24, avec des sessions de responsabilité successives',
  },
  {
    before: 'Des comptes partagés par équipe',
    after: 'Des comptes individuels, des équipes séparées des droits',
  },
  {
    before: 'Des paiements regroupés',
    after: 'Un rapprochement séparé par moyen de paiement',
  },
  {
    before: 'Un hors-ligne fragile',
    after: 'Une vente qui continue sans Internet, sans perte ni doublon au retour du réseau',
  },
];

const COMMITMENTS = [
  {
    title: 'Fiabilité',
    text: 'Chaque chiffre affiché s’explique par les opérations qui le composent. Une erreur se corrige par une contre-opération motivée, jamais par effacement.',
  },
  {
    title: 'Simplicité',
    text: 'Un navigateur suffit, sur ordinateur, tablette ou téléphone. Les écrans parlent le langage de l’officine, en francs CFA.',
  },
  {
    title: 'Traçabilité',
    text: 'Chaque opération porte son auteur, son poste, sa date et son motif, dans un journal où toute modification après coup se détecte.',
  },
  {
    title: 'Continuité',
    text: 'La caisse reste ouverte aux relais d’équipe, et la vente simple continue pendant une coupure Internet.',
  },
];

/** Rôles prévus par la gouvernance du projet (PRD) : les noms seront publiés après validation. */
const ROLES = [
  'Porteur du projet',
  'Développeur principal',
  'Designer UX/UI',
  'Pharmacien référent',
  'Juriste',
  'Officines pilotes',
];

export function AboutPage() {
  const contacts = useContacts();
  return (
    <>
      <section className="relative overflow-hidden bg-gradient-to-b from-brand-50 to-white">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -top-40 right-[-10%] h-[28rem] w-[60rem] rounded-[50%] border-t-[10px] border-accent-400/60"
        />
        <Container className="relative py-16 lg:py-24">
          <Eyebrow>À propos de PHARVO</Eyebrow>
          <h1 className="mt-3 max-w-3xl text-4xl font-semibold leading-tight tracking-tight text-brand-900 sm:text-5xl">
            Une solution née à Saint-Louis, pour les officines du Sénégal.
          </h1>
          <p className="mt-6 max-w-2xl text-lg text-slate-600">
            PHARVO est une plateforme de gestion et de pilotage d’officine dont la valeur centrale
            est la preuve : chaque chiffre affiché s’explique, se vérifie et se rattache à des
            opérations identifiables.
          </p>
          <p className="mt-6 text-lg font-semibold italic text-brand-700">{TAGLINE}</p>
        </Container>
      </section>

      <section aria-labelledby="histoire" className="py-16 sm:py-20">
        <Container className="grid gap-12 lg:grid-cols-2">
          <div>
            <Eyebrow>Notre histoire</Eyebrow>
            <h2 id="histoire" className="mt-2 text-3xl font-semibold tracking-tight text-brand-900">
              Partir du terrain, à Saint-Louis
            </h2>
            <div className="mt-5 space-y-4 text-slate-600">
              <p>
                PHARVO est né à Saint-Louis, au Sénégal, d’un constat simple : une officine tourne
                souvent jour et nuit, avec plusieurs équipes qui se relaient sur la même caisse, et
                les logiciels habituels ne permettent pas de savoir qui a encaissé quoi, ni d’où
                vient un écart.
              </p>
              <p>
                Le projet s’est construit avec une exigence : ne rien présenter comme acquis qui ne
                soit vérifiable. Les règles pharmaceutiques, fiscales et juridiques qui restent à
                confirmer sont paramétrables et signalées « à valider », jamais codées comme des
                certitudes.
              </p>
              <p>
                Un pilote est prévu avec des pharmacies de Saint-Louis, avant l’extension à
                l’ensemble du Sénégal.
              </p>
            </div>
          </div>
          <div className="grid gap-5 self-start">
            <div className="rounded-3xl bg-brand-900 p-8 text-white">
              <Eyebrow light>Vision</Eyebrow>
              <p className="mt-3 text-lg leading-relaxed text-brand-50">
                Donner au titulaire la capacité de comprendre comment chaque montant a été constitué
                : par qui, à quel moment, à partir de quelles ventes et avec quels moyens de
                paiement.
              </p>
            </div>
            <div className="rounded-3xl bg-white p-8 shadow-sm ring-1 ring-brand-100">
              <Eyebrow>Mission</Eyebrow>
              <p className="mt-3 text-lg leading-relaxed text-slate-700">
                Offrir aux officines un outil unique, simple et fiable pour la vente, la caisse, le
                stock par lots et les équipes, où chaque opération a un responsable et chaque écart
                peut être investigué.
              </p>
            </div>
          </div>
        </Container>
      </section>

      <section aria-labelledby="problemes" className="bg-brand-50 py-16 sm:py-20">
        <Container>
          <div className="mx-auto max-w-2xl text-center">
            <Eyebrow>Les problèmes que nous voulons résoudre</Eyebrow>
            <h2
              id="problemes"
              className="mt-2 text-3xl font-semibold tracking-tight text-brand-900"
            >
              Ce que vivent les officines au quotidien
            </h2>
          </div>
          <div className="mt-10 grid gap-5 sm:grid-cols-2">
            {PROBLEMS.map((p) => (
              <div key={p.title} className="rounded-2xl bg-white p-6 shadow-sm">
                <h3 className="font-semibold text-brand-900">{p.title}</h3>
                <p className="mt-2 text-sm leading-relaxed text-slate-600">{p.text}</p>
              </div>
            ))}
          </div>
        </Container>
      </section>

      <section aria-labelledby="valeur" className="py-16 sm:py-20">
        <Container>
          <div className="mx-auto max-w-2xl text-center">
            <Eyebrow>Proposition de valeur</Eyebrow>
            <h2 id="valeur" className="mt-2 text-3xl font-semibold tracking-tight text-brand-900">
              Chaque chiffre a une origine
            </h2>
            <p className="mt-4 text-slate-600">
              Chaque opération a un responsable. Chaque écart peut être investigué.
            </p>
          </div>
          <div className="mt-10 overflow-hidden rounded-3xl ring-1 ring-brand-100">
            <div className="hidden grid-cols-2 bg-brand-900 text-sm font-semibold text-white sm:grid">
              <p className="px-6 py-3">Logiciel d’officine classique</p>
              <p className="px-6 py-3">PHARVO</p>
            </div>
            <ul className="divide-y divide-brand-100 bg-white">
              {VALUE.map((v) => (
                <li key={v.before} className="grid gap-1 px-6 py-4 sm:grid-cols-2 sm:gap-6">
                  <p className="text-sm text-slate-500">
                    <span className="sm:hidden">Avant : </span>
                    {v.before}
                  </p>
                  <p className="text-sm font-medium text-brand-900">
                    <span
                      aria-hidden="true"
                      className="mr-2 inline-flex h-5 w-5 items-center justify-center rounded-full bg-brand-50 text-xs font-bold text-brand-700"
                    >
                      ✓
                    </span>
                    {v.after}
                  </p>
                </li>
              ))}
            </ul>
          </div>
        </Container>
      </section>

      <section aria-labelledby="engagements" className="bg-brand-950 py-16 sm:py-20">
        <Container>
          <div className="mx-auto max-w-2xl text-center">
            <Eyebrow light>Nos engagements</Eyebrow>
            <h2 id="engagements" className="mt-2 text-3xl font-semibold tracking-tight text-white">
              Fiabilité, simplicité, traçabilité, continuité
            </h2>
          </div>
          <div className="mt-10 grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
            {COMMITMENTS.map((c) => (
              <div key={c.title} className="rounded-2xl bg-white/5 p-6 ring-1 ring-white/10">
                <span
                  className="bg-gradient-accent block h-1 w-10 rounded-full"
                  aria-hidden="true"
                />
                <h3 className="mt-4 text-lg font-semibold text-white">{c.title}</h3>
                <p className="mt-2 text-sm leading-relaxed text-brand-100">{c.text}</p>
              </div>
            ))}
          </div>
        </Container>
      </section>

      <section aria-labelledby="equipe" className="py-16 sm:py-20">
        <Container className="grid gap-12 lg:grid-cols-2">
          <div>
            <Eyebrow>Équipe</Eyebrow>
            <h2 id="equipe" className="mt-2 text-3xl font-semibold tracking-tight text-brand-900">
              Un projet porté collectivement
            </h2>
            <p className="mt-4 text-slate-600">
              La gouvernance du projet réunit les compétences nécessaires à un logiciel d’officine
              fiable. Les membres de l’équipe seront présentés ici dès que leurs informations auront
              été validées.
            </p>
            <ul className="mt-6 flex flex-wrap gap-2">
              {ROLES.map((r) => (
                <li
                  key={r}
                  className="rounded-full bg-brand-50 px-4 py-1.5 text-sm font-medium text-brand-800 ring-1 ring-brand-100"
                >
                  {r}
                </li>
              ))}
            </ul>
          </div>
          <div>
            <Eyebrow>Partenaires</Eyebrow>
            <h2 className="mt-2 text-3xl font-semibold tracking-tight text-brand-900">
              Développement et accompagnement
            </h2>
            <div className="mt-6 rounded-3xl bg-white p-6 shadow-sm ring-1 ring-brand-100">
              <p className="text-sm text-slate-500">Équipe de développement</p>
              <p className="mt-1 text-xl font-semibold text-brand-900">{DEV_TEAM.name}</p>
              <DevLinks className="mt-4" />
            </div>
            <div className="mt-4 rounded-3xl bg-brand-50 p-6">
              <p className="font-semibold text-brand-900">Officines pionnières</p>
              <p className="mt-1 text-sm text-slate-600">
                Les premières pharmacies partenaires participent à la construction de PHARVO.
              </p>
              <a
                href="/#pionnieres"
                className="mt-3 inline-flex font-semibold text-brand-700 hover:underline"
              >
                Devenir une officine pionnière →
              </a>
            </div>
          </div>
        </Container>
      </section>

      <ContactsSection contacts={contacts} />
    </>
  );
}

const DEV_ICONS = {
  facebook: FacebookIcon,
  instagram: InstagramIcon,
  linkedin: LinkedInIcon,
  youtube: YouTubeIcon,
} as const;

/** Liens de l'équipe de développement (document « lien RSN »), ouverts dans un nouvel onglet. */
export function DevLinks({ className = '', dark = false }: { className?: string; dark?: boolean }) {
  return (
    <ul className={`flex flex-wrap gap-2 ${className}`}>
      {DEV_TEAM.links.map((l) => {
        const Icon = DEV_ICONS[l.kind];
        return (
          <li key={l.href}>
            <a
              href={l.href}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={`${DEV_TEAM.name} sur ${l.label} (nouvel onglet)`}
              className={`inline-flex items-center gap-2 rounded-full px-3 py-1.5 text-sm font-medium ring-1 transition ${
                dark
                  ? 'text-slate-600 ring-brand-100 hover:bg-brand-50 hover:text-brand-800'
                  : 'bg-brand-50 text-brand-800 ring-brand-100 hover:bg-brand-100'
              }`}
            >
              <Icon className="h-4 w-4" />
              {l.label}
            </a>
          </li>
        );
      })}
    </ul>
  );
}

function ContactsSection({ contacts }: { contacts: SiteContacts }) {
  const wa = whatsappHref(contacts);
  const items: {
    icon: ReactNode;
    label: string;
    value: string;
    href?: string;
    external?: boolean;
  }[] = [];
  if (contacts.phone) {
    items.push({
      icon: <PhoneIcon />,
      label: 'Téléphone',
      value: contacts.phone,
      href: telHref(contacts.phone),
    });
  }
  if (wa) {
    items.push({
      icon: <WhatsAppIcon className="h-5 w-5" />,
      label: 'WhatsApp',
      value: 'Écrire à l’équipe',
      href: wa,
      external: true,
    });
  }
  if (contacts.email) {
    items.push({
      icon: <MailIcon />,
      label: 'E-mail',
      value: contacts.email,
      href: `mailto:${contacts.email}`,
    });
  }
  if (contacts.address) {
    items.push({ icon: <PinIcon />, label: 'Localisation', value: contacts.address });
  }
  if (contacts.website) {
    items.push({
      icon: <GlobeIcon />,
      label: 'Site internet',
      value: contacts.website.replace(/^https:\/\//, '').replace(/\/$/, ''),
      href: contacts.website,
      external: true,
    });
  }
  const socials = (
    [
      ['Facebook', contacts.facebook, FacebookIcon],
      ['Instagram', contacts.instagram, InstagramIcon],
      ['LinkedIn', contacts.linkedin, LinkedInIcon],
      ['YouTube', contacts.youtube, YouTubeIcon],
      ['TikTok', contacts.tiktok, TikTokIcon],
    ] as const
  ).filter(([, href]) => href);

  return (
    <section id="contacts" aria-labelledby="contacts-titre" className="bg-brand-50 py-16 sm:py-20">
      <Container>
        <div className="mx-auto max-w-2xl text-center">
          <Eyebrow>Contacts</Eyebrow>
          <h2
            id="contacts-titre"
            className="mt-2 text-3xl font-semibold tracking-tight text-brand-900"
          >
            Parlons de votre officine
          </h2>
          <p className="mt-4 text-slate-600">
            Une question, une démonstration, un accompagnement : l’équipe PHARVO vous répond.
          </p>
        </div>
        <ul className="mx-auto mt-10 grid max-w-4xl gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {items.map((it) => {
            const body = (
              <>
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-brand-800 text-white">
                  {it.icon}
                </span>
                <span className="min-w-0">
                  <span className="block text-sm text-slate-500">{it.label}</span>
                  <span className="block break-words font-semibold text-brand-900">{it.value}</span>
                </span>
              </>
            );
            const cls =
              'flex h-full items-center gap-4 rounded-2xl bg-white p-5 shadow-sm ring-1 ring-brand-100';
            return (
              <li key={it.label}>
                {it.href ? (
                  <a
                    href={it.href}
                    {...(it.external ? { target: '_blank', rel: 'noopener noreferrer' } : {})}
                    className={`${cls} transition hover:ring-brand-600`}
                  >
                    {body}
                  </a>
                ) : (
                  <div className={cls}>{body}</div>
                )}
              </li>
            );
          })}
        </ul>
        {socials.length > 0 && (
          <ul className="mt-8 flex flex-wrap justify-center gap-3">
            {socials.map(([label, href, Icon]) => (
              <li key={label}>
                <a
                  href={href!}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-2 rounded-full bg-white px-4 py-2 text-sm font-medium text-brand-800 shadow-sm ring-1 ring-brand-100 hover:ring-brand-600"
                >
                  <Icon className="h-4 w-4" />
                  {label}
                </a>
              </li>
            ))}
          </ul>
        )}
      </Container>
    </section>
  );
}
