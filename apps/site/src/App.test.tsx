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

  it('ne publie aucun formulaire sans adresse de contact configurée', () => {
    render(<App />);
    expect(screen.queryByRole('form', { name: 'Demande de démo' })).toBeNull();
    expect(screen.getByRole('note').textContent).toMatch(/programme pilote/);
  });
});
