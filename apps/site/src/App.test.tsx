import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from './App';
import { DEV_TEAM, MODULES } from './content';
import { PLANS } from './pricing';

describe('Site vitrine', () => {
  afterEach(cleanup);

  it('présente la promesse et les appels à l’action', () => {
    render(<App />);
    expect(screen.getByRole('heading', { level: 1 }).textContent).toMatch(
      /Chaque chiffre a une origine/,
    );
    expect(screen.getAllByRole('link', { name: 'Demander une démo' }).length).toBeGreaterThan(0);
    expect(screen.getAllByRole('link', { name: 'Se connecter' }).length).toBeGreaterThan(0);
  });

  it('change de fonctionnalité au clic sur un onglet', () => {
    render(<App />);
    const stock = MODULES.find((m) => m.id === 'stock')!;
    fireEvent.click(screen.getByRole('tab', { name: stock.tab }));
    expect(screen.getByRole('tab', { name: stock.tab }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('tabpanel').textContent).toContain(stock.title);
  });

  it('présente les quatre forfaits et bascule en annuel avec deux mois offerts', () => {
    render(<App />);
    for (const name of ['COMPTOIR', 'DISPENSATION', 'GARDE', 'RÉSEAU']) {
      expect(screen.getByRole('heading', { name: `PHARVO ${name}` })).toBeTruthy();
    }
    expect(screen.getByText('Recommandé')).toBeTruthy();
    // La bibliothèque de test normalise l'espace insécable en espace simple.
    const price = (text: string) => (_: string, el: Element | null) =>
      (el?.textContent ?? '').replace(/\s/g, ' ') === text;
    expect(screen.getAllByText(price('12 500 F')).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('radio', { name: 'Annuel' }));
    expect(screen.getAllByText(price('125 000 F')).length).toBeGreaterThan(0);
    expect(screen.getAllByText(price('2 mois offerts · 25 000 F économisés')).length).toBe(1);
    expect(screen.getAllByRole('button', { name: 'Demander un devis' }).length).toBe(1);
  });

  it('signale les fonctionnalités en développement et propose la candidature pionnière', () => {
    render(<App />);
    expect(screen.getAllByText('Bientôt').length).toBeGreaterThan(0);
    // Seules les fonctions multi-officines du forfait RÉSEAU restent à livrer.
    expect(
      PLANS.flatMap((p) => p.features.filter((f) => f.status === 'soon').map(() => p.id)),
    ).toEqual(['reseau', 'reseau', 'reseau']);
    const form = screen.getByRole('form', { name: 'Candidature officine pionnière' });
    expect(form).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Choisir GARDE' }).getAttribute('href')).toMatch(
      /#\/inscription\?forfait=garde$/,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Demander un devis' }));
    expect((screen.getByLabelText('Forfait envisagé') as HTMLSelectElement).value).toBe('RÉSEAU');
    expect(screen.getByRole('button', { name: 'Envoyer par WhatsApp' })).toBeTruthy();
  });

  it('renomme « Questions » en « FAQ » sans changer la section, et ajoute « À propos »', () => {
    render(<App />);
    const nav = screen.getByRole('navigation', { name: 'Navigation principale' });
    expect(nav.textContent).toContain('FAQ');
    expect(nav.textContent).not.toContain('Questions');
    const faq = screen.getAllByRole('link', { name: 'FAQ' })[0]!;
    expect(faq.getAttribute('href')).toBe('/#faq');
    expect(document.getElementById('faq')).toBeTruthy();
    expect(screen.getAllByRole('link', { name: 'À propos' })[0]!.getAttribute('href')).toBe(
      '/a-propos',
    );
  });

  it('pied de page : liens de l’équipe de développement, ouverts en sécurité', () => {
    render(<App />);
    const footer = screen.getByRole('navigation', { name: 'Développement et partenaires' });
    const links = footer.querySelectorAll('a');
    expect([...links].map((a) => a.getAttribute('href'))).toEqual(
      DEV_TEAM.links.map((l) => l.href),
    );
    for (const a of links) {
      expect(a.getAttribute('target')).toBe('_blank');
      expect(a.getAttribute('rel')).toBe('noopener noreferrer');
    }
  });

  it('bouton WhatsApp flottant avec message pré-rempli', () => {
    render(<App />);
    const wa = screen.getByRole('link', { name: /Contactez l’équipe PHARVO sur WhatsApp/ });
    expect(wa.getAttribute('href')).toMatch(/^https:\/\/wa\.me\/\d+\?text=Bonjour/);
    expect(wa.getAttribute('rel')).toBe('noopener noreferrer');
    expect(screen.getByRole('tooltip').textContent).toBe(
      'Besoin d’aide ? Contactez-nous sur WhatsApp',
    );
  });

  it('page À propos : histoire, vision, engagements, équipe sans nom inventé, contacts', () => {
    window.history.pushState({}, '', '/a-propos');
    try {
      render(<App />);
      expect(screen.getByRole('heading', { level: 1 }).textContent).toContain('Saint-Louis');
      for (const t of ['Fiabilité', 'Simplicité', 'Traçabilité', 'Continuité']) {
        expect(screen.getByRole('heading', { name: t })).toBeTruthy();
      }
      expect(screen.getByText(/Vision/)).toBeTruthy();
      expect(screen.getByText(/seront présentés ici dès que/)).toBeTruthy();
      expect(screen.getByRole('heading', { name: 'Parlons de votre officine' })).toBeTruthy();
      expect(screen.queryByRole('heading', { name: /Que souhaitez-vous maîtriser/ })).toBeNull();
      const current = screen.getAllByRole('link', { name: 'À propos' })[0]!;
      expect(current.getAttribute('aria-current')).toBe('page');
    } finally {
      window.history.pushState({}, '', '/');
    }
  });
});
