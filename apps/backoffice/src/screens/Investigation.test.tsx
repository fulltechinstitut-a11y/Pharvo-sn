import type { CompareResult, InvestigationResult } from '@pharvo/domain';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SessionProvider } from '../session';
import { InvestigationScreen } from './Investigation';

const RESULT: InvestigationResult = {
  firstDay: '2026-12-06',
  lastDay: '2026-12-12',
  truncated: false,
  generatedAt: '2026-12-12T15:00:00.000Z',
  rows: [
    {
      ref: { kind: 'operation', id: 'op-rev' },
      at: '2026-12-12T11:00:00.000Z',
      type: 'sale.reversal',
      label: 'Annulation / retour',
      detail: 'Ticket n° 12 · Paracétamol 500 mg',
      amountXof: -600,
      authorName: 'Ibou Diallo',
      deviceName: 'Comptoir 1',
      validatorName: 'Fatou Kane',
      reason: 'Erreur de saisie',
      sync: 'online',
    },
    {
      ref: { kind: 'offline', id: 'iss-1' },
      at: '2026-12-12T10:00:00.000Z',
      type: 'offline_sale.pending',
      label: 'Vente hors-ligne à résoudre',
      detail: 'Stock insuffisant',
      amountXof: 2_000,
      authorName: 'Awa Ndiaye',
      deviceName: 'Comptoir 2',
      validatorName: null,
      reason: null,
      sync: 'pending',
    },
  ],
};

const COMPARE: CompareResult = {
  by: 'group',
  firstDay: '2026-12-06',
  lastDay: '2026-12-12',
  generatedAt: '2026-12-12T15:00:00.000Z',
  rows: [
    {
      key: 'g1',
      name: 'Équipe du matin',
      salesCount: 2,
      salesXof: 1_800,
      reversalsCount: 1,
      reversalsXof: 600,
      discountsCount: 0,
      discountsXof: 0,
      gapsCount: 1,
      shortXof: 500,
      overXof: 0,
    },
  ],
  unattributedGaps: { count: 1, gapXof: -1_000 },
};

const OPERATION = {
  id: 'op-rev',
  type: 'sale.reversal',
  label: 'Annulation / retour',
  authorName: 'Ibou Diallo',
  deviceName: 'Comptoir 1',
  drawerName: 'Caisse 1',
  localTs: '2026-12-12T11:00:00.000Z',
  serverTs: '2026-12-12T11:00:01.000Z',
  amountXof: 600,
  reason: 'Erreur de saisie',
  payload: {},
  linked: { id: 'op-sale', label: 'Vente', at: '2026-12-12T09:00:00.000Z' },
  history: [],
  sale: null,
};

function setup() {
  const urls: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      urls.push(url);
      if (url.includes('/investigation/options')) {
        return new Response(
          JSON.stringify({
            users: [{ id: 'u-ibou', name: 'Ibou Diallo' }],
            devices: [],
            groups: [{ id: 'g1', name: 'Équipe du matin' }],
            products: [],
          }),
        );
      }
      if (url.includes('/investigation/compare')) return new Response(JSON.stringify(COMPARE));
      if (url.includes('/operations/')) return new Response(JSON.stringify(OPERATION));
      return new Response(JSON.stringify(RESULT));
    }),
  );
  render(
    <SessionProvider
      me={{
        id: 'u1',
        fullName: 'X',
        login: 'x',
        isOwner: true,
        mfaEnrolled: true,
        mfaVerified: true,
      }}
      permissions={{ isOwner: true, roles: [], activeGroups: [], permissions: [] as never }}
      onRefresh={async () => undefined}
      onLogout={async () => undefined}
    >
      <InvestigationScreen />
    </SessionProvider>,
  );
  return urls;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('investigation', () => {
  it('cherche avec filtres et raccourcis, et ouvre le détail', async () => {
    const urls = setup();
    expect(await screen.findByText('Fatou Kane')).toBeTruthy();
    expect(screen.getByText('Motif : Erreur de saisie')).toBeTruthy();
    // Badge du résultat + choix du filtre Synchronisation.
    expect(screen.getAllByText('Hors-ligne, en attente de décision')).toHaveLength(2);

    fireEvent.change(screen.getByPlaceholderText(/ex\. 128/), { target: { value: 'Ibou' } });
    await screen.findByRole('option', { name: 'Ibou Diallo' });
    fireEvent.change(screen.getByLabelText('Caissier / auteur'), { target: { value: 'u-ibou' } });
    fireEvent.click(screen.getByRole('button', { name: 'Chercher' }));
    await waitFor(() =>
      expect(urls.some((u) => u.includes('q=Ibou') && u.includes('userId=u-ibou'))).toBe(true),
    );

    fireEvent.click(screen.getByRole('button', { name: 'Remises' }));
    await waitFor(() => expect(urls.some((u) => u.includes('preset=discount'))).toBe(true));

    fireEvent.click(screen.getByText('Annulation / retour'));
    expect(await screen.findByText(/Se rapporte à/)).toBeTruthy();
    expect(urls.some((u) => u.endsWith('/operations/op-rev'))).toBe(true);
  });

  it('compare les équipes et montre les écarts contestés à part', async () => {
    const urls = setup();
    fireEvent.click(screen.getByRole('tab', { name: 'Comparatif' }));
    expect(await screen.findByText('Équipe du matin')).toBeTruthy();
    expect(screen.getByText(/non attribués/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Regrouper par'), { target: { value: 'shift' } });
    await waitFor(() => expect(urls.some((u) => u.includes('by=shift'))).toBe(true));
    for (const [label, by] of [
      ['Personne', 'user'],
      ['Poste', 'device'],
    ] as const) {
      expect(screen.getByRole('option', { name: label })).toBeTruthy();
      fireEvent.change(screen.getByLabelText('Regrouper par'), { target: { value: by } });
      await waitFor(() => expect(urls.some((u) => u.includes(`by=${by}`))).toBe(true));
    }
  });
});
