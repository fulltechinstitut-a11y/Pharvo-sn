import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RelayReminder } from './Relay';

const shifts = [
  { name: 'Matin', start: '08:00', groupId: null, days: [1, 2, 3, 4, 5, 6, 7] },
  { name: 'Soir', start: '16:00', groupId: null, days: [1, 2, 3, 4, 5] },
];

afterEach(cleanup);

describe('rappel de relève', () => {
  it('invite à passer la caisse à l’heure de relais, puis se laisse reporter', () => {
    const onHandover = vi.fn();
    // Vendredi 11 décembre 2026, 16:05 à Dakar.
    render(
      <RelayReminder
        shifts={shifts}
        onHandover={onHandover}
        now={new Date('2026-12-11T16:05:00Z')}
      />,
    );
    expect(screen.getByRole('status').textContent).toContain('« Soir » commence à 16:00');
    fireEvent.click(screen.getByRole('button', { name: 'Passer la caisse' }));
    expect(onHandover).toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Plus tard' }));
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('se tait hors du quart d’heure et hors des jours de présence', () => {
    render(<RelayReminder shifts={shifts} now={new Date('2026-12-11T16:30:00Z')} />);
    expect(screen.queryByRole('status')).toBeNull();
    cleanup();
    // Samedi : pas de shift du soir.
    render(<RelayReminder shifts={shifts} now={new Date('2026-12-12T16:05:00Z')} />);
    expect(screen.queryByRole('status')).toBeNull();
  });
});
