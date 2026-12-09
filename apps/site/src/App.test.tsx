import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from './App';
import { MODULES } from './content';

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
    expect(screen.getAllByText('Bientôt').length).toBeGreaterThan(5);
    const form = screen.getByRole('form', { name: 'Candidature officine pionnière' });
    expect(form).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Choisir GARDE' }).getAttribute('href')).toMatch(
      /#\/inscription\?forfait=garde$/,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Demander un devis' }));
    expect((screen.getByLabelText('Forfait envisagé') as HTMLSelectElement).value).toBe('RÉSEAU');
    expect(screen.getByRole('button', { name: 'Envoyer par WhatsApp' })).toBeTruthy();
  });
});
