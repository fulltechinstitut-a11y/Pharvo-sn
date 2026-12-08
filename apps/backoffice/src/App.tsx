import { useEffect, useState, type ReactElement } from 'react';
import { deviceStore } from './device';
import { MODULES, type ScreenId } from './modules';
import { DeviceSetup, Login, MfaEnroll, MfaVerify } from './screens/Auth';
import { DevicesScreen } from './screens/Devices';
import { GroupsScreen } from './screens/Groups';
import { HistoryScreen } from './screens/History';
import { RolesScreen } from './screens/Roles';
import { UsersScreen } from './screens/Users';
import { SessionProvider, useAuth, useSession } from './session';
import { useApiHealth, type ApiState } from './useApiHealth';

const API_LABEL: Record<ApiState, string> = {
  loading: 'API : vérification…',
  ok: 'API : opérationnelle',
  degraded: 'API : base de données indisponible',
  unreachable: 'API : injoignable',
};

const SCREENS: Record<ScreenId, () => ReactElement> = {
  users: UsersScreen,
  groups: GroupsScreen,
  roles: RolesScreen,
  devices: DevicesScreen,
  history: HistoryScreen,
};

export function App() {
  const [hasDevice, setHasDevice] = useState(() => deviceStore.get() !== null);
  const { state, reload, logout } = useAuth();

  if (!hasDevice) return <DeviceSetup onDone={() => setHasDevice(true)} />;
  if (state.status === 'loading') return <div className="p-8 text-slate-500">Chargement…</div>;
  if (state.status === 'anonymous')
    return (
      <Login
        onLoggedIn={() => void reload()}
        onResetDevice={() => {
          deviceStore.clear();
          setHasDevice(false);
        }}
      />
    );
  if (state.status === 'mfa_enrollment')
    return <MfaEnroll me={state.me} onDone={() => void reload()} onLogout={() => void logout()} />;
  if (state.status === 'mfa_verify')
    return <MfaVerify me={state.me} onDone={() => void reload()} onLogout={() => void logout()} />;

  return (
    <SessionProvider
      me={state.me}
      permissions={state.permissions}
      onRefresh={reload}
      onLogout={logout}
    >
      <Shell />
    </SessionProvider>
  );
}

function Shell() {
  const { me, can, permissions, logout } = useSession();
  const api = useApiHealth();
  const visible = MODULES.filter(
    (m) => !m.screen || !m.requires || m.requires.some((r) => can(r.module, r.action)),
  );
  const firstScreen = visible.find((m) => m.screen)?.screen ?? null;
  const [screen, setScreen] = useState<ScreenId | null>(() => {
    const fromHash = window.location.hash.slice(1) as ScreenId;
    return visible.some((m) => m.screen === fromHash) ? fromHash : firstScreen;
  });
  useEffect(() => {
    if (screen) window.location.hash = screen;
  }, [screen]);
  const Screen = screen ? SCREENS[screen] : null;
  const roleNames = me.isOwner
    ? 'Titulaire'
    : permissions.roles.map((r) => r.name).join(', ') || 'Aucun rôle';

  return (
    <div className="flex min-h-screen bg-slate-50 text-slate-900">
      <nav className="flex w-64 shrink-0 flex-col bg-pharvo-700 p-4 text-white">
        <div className="mb-6 flex items-center gap-2">
          <img src="/logo.png" alt="" className="h-8 w-8 rounded" />
          <span className="font-semibold">PHARVO</span>
        </div>
        <ul className="flex-1 space-y-1 text-sm">
          {visible.map((m) =>
            m.screen ? (
              <li key={m.label}>
                <button
                  type="button"
                  onClick={() => setScreen(m.screen!)}
                  className={`w-full rounded px-2 py-1.5 text-left ${
                    screen === m.screen ? 'bg-white/15 font-medium' : 'hover:bg-white/10'
                  }`}
                >
                  {m.label}
                </button>
              </li>
            ) : (
              <li
                key={m.label}
                className="flex justify-between px-2 py-1.5 opacity-50"
                title="Module à venir"
              >
                <span>{m.label}</span>
                <span className="text-xs">{m.sprint}</span>
              </li>
            ),
          )}
        </ul>
        <div className="mt-6 border-t border-white/20 pt-4 text-sm">
          <div className="font-medium">{me.fullName}</div>
          <div className="text-xs opacity-75">{roleNames}</div>
          <div className="mt-1 text-xs opacity-60">{API_LABEL[api]}</div>
          <button
            type="button"
            onClick={() => void logout()}
            className="mt-3 text-xs underline opacity-80 hover:opacity-100"
          >
            Se déconnecter
          </button>
        </div>
      </nav>
      <main className="min-w-0 flex-1 p-8">
        {Screen ? (
          <Screen />
        ) : (
          <div className="max-w-xl">
            <h1 className="text-2xl font-semibold">Bienvenue, {me.fullName}</h1>
            <p className="mt-2 text-slate-600">
              Aucun module du back-office ne vous est ouvert pour l'instant. Demandez au titulaire
              de vous attribuer un rôle.
            </p>
          </div>
        )}
      </main>
    </div>
  );
}
