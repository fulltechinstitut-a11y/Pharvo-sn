import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ShiftsSetting } from './Shifts';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('shifts et heures de relais', () => {
  it('charge, ajoute un shift avec équipe et jours, puis enregistre', async () => {
    const posts: unknown[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (init?.method === 'POST') {
          const body = JSON.parse(String(init.body)) as { shifts: unknown[] };
          posts.push(body);
          return new Response(JSON.stringify(body), { status: 201 });
        }
        if (url.endsWith('/groups')) {
          return new Response(
            JSON.stringify([{ id: 'g1', name: 'Équipe de nuit', status: 'active' }]),
            { status: 200 },
          );
        }
        return new Response(
          JSON.stringify({
            lockMinutes: 10,
            shifts: [{ name: 'Matin', start: '08:00', groupId: null, days: [1, 2, 3, 4, 5, 6, 7] }],
          }),
          { status: 200 },
        );
      }),
    );
    render(<ShiftsSetting />);
    await waitFor(() => expect(screen.getByDisplayValue('Matin')).toBeTruthy());
    await waitFor(() => expect(screen.getAllByText('Équipe de nuit').length).toBeGreaterThan(0));

    fireEvent.click(screen.getByRole('button', { name: 'Ajouter un shift' }));
    const second = screen.getByLabelText('Shift 2');
    fireEvent.change(second.querySelector('input:not([type])')!, { target: { value: 'Nuit' } });
    fireEvent.change(second.querySelector('input[type=time]')!, { target: { value: '20:00' } });
    fireEvent.change(second.querySelector('select')!, { target: { value: 'g1' } });
    fireEvent.click(screen.getAllByLabelText('Dim').at(-1)!);
    fireEvent.click(screen.getByRole('button', { name: 'Enregistrer les shifts' }));

    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]).toEqual({
      shifts: [
        { name: 'Matin', start: '08:00', groupId: null, days: [1, 2, 3, 4, 5, 6, 7] },
        { name: 'Nuit', start: '20:00', groupId: 'g1', days: [1, 2, 3, 4, 5, 6] },
      ],
    });
    await waitFor(() => expect(screen.getByText(/Enregistré/)).toBeTruthy());
  });
});
