import { useCallback, useEffect, useState } from 'react';
import { setUnauthorizedHandler, tokenStore } from './api';
import { closeSession, type Cashier } from './cashier';
import { deviceStore } from './device';
import { startOutboxSync } from './offline/outbox';
import { useOnlineStatus } from './useOnlineStatus';
import { DeviceSetup, Home, Locked, Login, MfaStep } from './screens';
import { StatusBar } from './StatusBar';
import { Button } from './ui';

type Phase =
  | { name: 'setup' }
  | { name: 'login' }
  | { name: 'mfa'; cashier: Cashier }
  | { name: 'open'; cashier: Cashier }
  | { name: 'locked'; cashier: Cashier };

/** lockAfterMs : délai imposé (tests) ; sinon celui réglé par le titulaire. */
export function App({ lockAfterMs }: { lockAfterMs?: number }) {
  const [phase, setPhase] = useState<Phase>(() =>
    deviceStore.get() ? { name: 'login' } : { name: 'setup' },
  );

  useEffect(() => {
    // Au rechargement, on repart d'un écran de connexion : la session précédente est fermée.
    void closeSession();
  }, []);

  const lock = useCallback(async (cashier: Cashier) => {
    await closeSession();
    setPhase({ name: 'locked', cashier });
  }, []);

  // Envoi automatique des ventes hors-ligne par le poste (ADR-0023).
  useEffect(() => startOutboxSync(), []);

  // Internet revient pendant une session ouverte hors-ligne : la personne se reconnecte en ligne.
  const online = useOnlineStatus();
  useEffect(() => {
    if (online && phase.name === 'open' && phase.cashier.offline) {
      setPhase({ name: 'locked', cashier: { ...phase.cashier, offline: false } });
    }
  }, [online, phase]);

  const switchCashier = useCallback(async () => {
    await closeSession();
    setPhase({ name: 'login' });
  }, []);

  useEffect(() => {
    // Session révoquée (compte suspendu, poste retiré) : retour immédiat à la connexion.
    setUnauthorizedHandler(() => {
      tokenStore.clear();
      setPhase({ name: 'login' });
    });
    return () => setUnauthorizedHandler(null);
  }, []);

  const opened = (cashier: Cashier, mfaRequired: boolean) =>
    setPhase(mfaRequired ? { name: 'mfa', cashier } : { name: 'open', cashier });

  const cashier = phase.name === 'open' || phase.name === 'locked' ? phase.cashier : null;

  return (
    <div className="flex min-h-screen flex-col bg-slate-50 text-slate-900">
      <header className="flex flex-wrap items-center gap-x-3 gap-y-2 bg-pharvo-700 px-3 py-2 text-white sm:px-4">
        <img src="/logo.png" alt="" className="h-8 w-8 rounded" />
        <span className="font-semibold">
          PHARVO<span className="hidden sm:inline"> · Poste de caisse</span>
        </span>
        <span className="ml-auto truncate text-sm">
          {phase.name === 'open' ? (
            <>
              Caissier : <strong>{phase.cashier.fullName}</strong>
              {phase.cashier.offline ? ' (hors-ligne)' : ''}
            </>
          ) : phase.name === 'locked' ? (
            'Poste verrouillé'
          ) : (
            <span className="opacity-80">Aucune session ouverte</span>
          )}
        </span>
        {phase.name === 'open' && (
          <div className="flex w-full gap-2 sm:w-auto">
            <Button
              variant="secondary"
              className="flex-1 py-1.5 text-sm sm:flex-none"
              onClick={() => void lock(phase.cashier)}
            >
              Verrouiller
            </Button>
            <Button
              variant="secondary"
              className="flex-1 py-1.5 text-sm sm:flex-none"
              onClick={() => void switchCashier()}
            >
              Changer de caissier
            </Button>
          </div>
        )}
      </header>
      <StatusBar />
      <main className="grid flex-1 place-items-center p-3 sm:p-6">
        {phase.name === 'setup' && <DeviceSetup onDone={() => setPhase({ name: 'login' })} />}
        {phase.name === 'login' && (
          <Login
            onOpened={opened}
            onResetDevice={() => {
              deviceStore.clear();
              setPhase({ name: 'setup' });
            }}
          />
        )}
        {phase.name === 'mfa' && (
          <MfaStep
            cashier={phase.cashier}
            onDone={() => setPhase({ name: 'open', cashier: phase.cashier })}
            onCancel={() => void switchCashier()}
          />
        )}
        {phase.name === 'open' && cashier && (
          <Home cashier={cashier} lockAfterMs={lockAfterMs} onLock={() => void lock(cashier)} />
        )}
        {phase.name === 'locked' && (
          <Locked
            cashier={phase.cashier}
            onUnlocked={opened}
            onSwitch={() => void switchCashier()}
          />
        )}
      </main>
    </div>
  );
}
