import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SessionProvider } from '../session';
import { ExportButtons } from './ExportButtons';

function setup(opts: { owner: boolean; exportRight: boolean; fail?: boolean }) {
  const urls: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      urls.push(url);
      if (opts.fail) {
        return new Response(
          JSON.stringify({ code: 'validation', message: 'Plus de 10 000 lignes' }),
          {
            status: 400,
          },
        );
      }
      return new Response('a;b', {
        headers: { 'content-disposition': 'attachment; filename="pharvo-investigation.csv"' },
      });
    }),
  );
  const created = vi.fn(() => 'blob:x');
  // jsdom ne sait pas « naviguer » vers un blob : le clic du lien de téléchargement est simulé.
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
  vi.stubGlobal('URL', { ...URL, createObjectURL: created, revokeObjectURL: vi.fn() });
  render(
    <SessionProvider
      me={{
        id: 'u1',
        fullName: 'X',
        login: 'x',
        isOwner: opts.owner,
        mfaEnrolled: true,
        mfaVerified: true,
      }}
      permissions={{
        isOwner: opts.owner,
        roles: [],
        activeGroups: [],
        permissions: (opts.exportRight
          ? [{ module: 'reports', action: 'export', scope: 'all', limits: {} }]
          : [{ module: 'reports', action: 'view', scope: 'all', limits: {} }]) as never,
      }}
      onRefresh={async () => undefined}
      onLogout={async () => undefined}
    >
      <ExportButtons path="/exports/investigation?method=wave" />
    </SessionProvider>,
  );
  return { urls, created };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('boutons d’export', () => {
  it('télécharge le fichier dans le format choisi', async () => {
    const { urls, created } = setup({ owner: false, exportRight: true });
    fireEvent.click(screen.getByRole('button', { name: 'Excel' }));
    await waitFor(() => expect(created).toHaveBeenCalled());
    expect(urls).toEqual(['/api/exports/investigation?method=wave&format=xlsx']);
  });

  it('affiche l’erreur du serveur (trop de lignes)', async () => {
    setup({ owner: true, exportRight: false, fail: true });
    fireEvent.click(screen.getByRole('button', { name: 'PDF' }));
    expect(await screen.findByText('Plus de 10 000 lignes')).toBeTruthy();
  });

  it('reste caché sans le droit d’export', () => {
    setup({ owner: false, exportRight: false });
    expect(screen.queryByRole('button', { name: 'CSV' })).toBeNull();
  });
});
