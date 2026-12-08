import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';

describe('Back-office App', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('affiche les modules et l’état de l’API', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ status: 'ok' }))),
    );
    render(<App />);
    expect(screen.getByText('Tableau de bord')).toBeTruthy();
    expect(await screen.findByText('API : opérationnelle')).toBeTruthy();
  });
});
