import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SessionProvider } from '../session';
import { AnomaliesSection, type Anomaly } from './Anomalies';

const GAP: Anomaly = {
  id: 'a1',
  status: 'open',
  reason: 'Manque en caisse',
  createdAt: '2026-12-09T14:00:00.000Z',
  drawerName: 'Caisse 1',
  responsibleUserId: 'moussa',
  responsibleUserName: 'Moussa Ba',
  incomingUserId: 'mame',
  incomingUserName: 'Mame Faye',
  expectedXof: 11_200,
  countedXof: 11_000,
  gapXof: -200,
  reserved: false,
  countDifferenceXof: 0,
  electronicGaps: { wave: -1_000 },
  initialNote: null,
  events: [
    {
      id: 'e1',
      kind: 'justification',
      note: 'Monnaie rendue en trop',
      userName: 'Moussa Ba',
      createdAt: '2026-12-09T15:00:00.000Z',
    },
  ],
  resolvedAt: null,
};

function setup(userId: string, grants: { module: string; action: string }[], isOwner = false) {
  const calls: { url: string; method: string; body: unknown }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({
        url,
        method: init?.method ?? 'GET',
        body: init?.body ? JSON.parse(init.body as string) : null,
      });
      if (init?.method === 'POST') return new Response('{}', { status: 201 });
      return new Response(JSON.stringify([GAP]), { status: 200 });
    }),
  );
  render(
    <SessionProvider
      me={{
        id: userId,
        fullName: 'X',
        login: 'x',
        isOwner,
        mfaEnrolled: true,
        mfaVerified: true,
      }}
      permissions={{
        isOwner,
        roles: [],
        activeGroups: [],
        permissions: grants.map((p) => ({ ...p, scope: 'all', limits: {} })) as never,
      }}
      onRefresh={async () => undefined}
      onLogout={async () => undefined}
    >
      <AnomaliesSection />
    </SessionProvider>,
  );
  return calls;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('écarts de caisse', () => {
  it('affiche l’écart, sa justification, et laisse le responsable justifier', async () => {
    const calls = setup('moussa', [{ module: 'cash_session', action: 'create' }]);
    await waitFor(() => expect(screen.getByText('Manque en caisse · Caisse 1')).toBeTruthy());
    expect(calls[0]!.url).toContain('/cash/anomalies?status=open');
    expect(screen.getByText('« Monnaie rendue en trop »')).toBeTruthy();
    expect(screen.getByText('Écart Wave')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Clôturer' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Justifier' }));
    fireEvent.change(screen.getByLabelText(/Explication/), { target: { value: 'Client pressé' } });
    fireEvent.click(screen.getByRole('button', { name: 'Envoyer', hidden: true }));
    await waitFor(() =>
      expect(calls.find((c) => c.method === 'POST')).toMatchObject({
        body: { note: 'Client pressé' },
      }),
    );
    expect(calls.find((c) => c.method === 'POST')!.url).toContain('/cash/anomalies/a1/justify');
  });

  it('propose la clôture à une personne habilitée non concernée seulement', async () => {
    setup('awa', [{ module: 'cash_session', action: 'validate' }]);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Clôturer' })).toBeTruthy());
    expect(screen.queryByRole('button', { name: 'Justifier' })).toBeNull();
    cleanup();
    setup('mame', [{ module: 'cash_session', action: 'validate' }]);
    await waitFor(() => expect(screen.getByText(/Cet écart vous concerne/)).toBeTruthy());
    expect(screen.queryByRole('button', { name: 'Clôturer' })).toBeNull();
  });
});
