import { act, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { StatusBar } from './StatusBar';

describe('StatusBar', () => {
  afterEach(() => vi.restoreAllMocks());

  it('affiche le passage hors ligne', () => {
    const onLine = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
    render(<StatusBar />);
    expect(screen.getByRole('status').textContent).toMatch(/En ligne/);

    onLine.mockReturnValue(false);
    act(() => {
      window.dispatchEvent(new Event('offline'));
    });
    expect(screen.getByRole('status').textContent).toMatch(/Hors ligne/);
  });
});
