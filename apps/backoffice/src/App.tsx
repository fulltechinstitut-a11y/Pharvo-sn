import { useEffect, useRef, useState, type ReactElement } from 'react';
import { MODULES, type ScreenId } from './modules';
import { EmailModal } from './screens/AccountLinks';
import { Login, MfaEnroll, MfaVerify } from './screens/Auth';
import { AislesScreen } from './screens/Aisles';
import { CashScreen } from './screens/Cash';
import { CustomersScreen } from './screens/Customers';
import { DashboardScreen } from './screens/Dashboard';
import { DayReportScreen } from './screens/DayReport';
import { SalesRegisterScreen } from './screens/SalesRegister';
import { CatalogScreen } from './screens/Catalog';
import { DevicesScreen } from './screens/Devices';
import { GroupsScreen } from './screens/Groups';
import { ForcedPasswordChange, PasswordModal } from './screens/Password';
import { HistoryScreen } from './screens/History';
import { InventoryScreen } from './screens/Inventory';
import { InvestigationScreen } from './screens/Investigation';
import { OfflineSalesScreen } from './screens/OfflineSales';
import { ReceptionsScreen } from './screens/Receptions';
import { RolesScreen } from './screens/Roles';
import { StockScreen } from './screens/Stock';
import { UsersScreen } from './screens/Users';
import { ValidationsScreen } from './screens/Validations';
import { SessionProvider, useAuth, useSession } from './session';
import { Notice } from './ui';
import { useApiHealth, type ApiState } from './useApiHealth';
import { WhatsAppButton } from './WhatsAppButton';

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
  catalog: CatalogScreen,
  stock: StockScreen,
  aisles: AislesScreen,
  receptions: ReceptionsScreen,
  cash: CashScreen,
  register: SalesRegisterScreen,
  customers: CustomersScreen,
  day: DayReportScreen,
  validations: ValidationsScreen,
  offline: OfflineSalesScreen,
  dashboard: DashboardScreen,
  investigation: InvestigationScreen,
  inventory: InventoryScreen,
};

export function App() {
  const { state, reload, logout } = useAuth();

  if (state.status === 'loading') return <div className="p-8 text-slate-500">Chargement…</div>;
  if (state.status === 'anonymous')
    return (
      <>
        <Login onLoggedIn={() => void reload()} />
        <WhatsAppButton />
      </>
    );
  if (state.status === 'mfa_enrollment')
    return <MfaEnroll me={state.me} onDone={() => void reload()} onLogout={() => void logout()} />;
  if (state.status === 'mfa_verify')
    return <MfaVerify me={state.me} onDone={() => void reload()} onLogout={() => void logout()} />;
  if (state.status === 'password_change')
    return (
      <ForcedPasswordChange
        me={state.me}
        onDone={() => void reload()}
        onLogout={() => void logout()}
      />
    );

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
  const [menuOpen, setMenuOpen] = useState(false);
  const [changingPassword, setChangingPassword] = useState(false);
  const [changingEmail, setChangingEmail] = useState(false);
  useEffect(() => {
    if (screen) window.location.hash = screen;
    setMenuOpen(false);
  }, [screen]);
  const visibleRef = useRef(visible);
  useEffect(() => {
    visibleRef.current = visible;
  });
  // Bouton « retour » du navigateur ou lien direct (#catalog, #stock…). Écouteur posé une seule
  // fois : reposé à chaque rendu, il manquerait l'événement qui redessine d'abord Root.
  useEffect(() => {
    const onHash = () => {
      const id = window.location.hash.slice(1) as ScreenId;
      if (visibleRef.current.some((m) => m.screen === id)) setScreen(id);
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);
  const Screen = screen ? SCREENS[screen] : null;
  const roleNames = me.isOwner
    ? 'Titulaire'
    : permissions.roles.map((r) => r.name).join(', ') || 'Aucun rôle';

  const current = visible.find((m) => m.screen === screen);

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 lg:flex">
      {/* Téléphone et tablette : barre du haut, menu en tiroir. Ordinateur : menu fixe à gauche. */}
      <header className="sticky top-0 z-30 flex items-center gap-3 bg-pharvo-700 px-4 py-3 text-white lg:hidden print:hidden">
        <button
          type="button"
          onClick={() => setMenuOpen(true)}
          aria-label="Ouvrir le menu"
          aria-expanded={menuOpen}
          className="-m-2 rounded p-2 hover:bg-white/10"
        >
          <svg
            viewBox="0 0 24 24"
            className="h-6 w-6"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
          >
            <path d="M4 6h16M4 12h16M4 18h16" strokeLinecap="round" />
          </svg>
        </button>
        <img src="/logo.png" alt="" className="h-7 w-7 rounded" />
        <span className="truncate font-semibold">{current?.label ?? 'PHARVO'}</span>
      </header>
      {menuOpen && (
        <div
          className="fixed inset-0 z-40 bg-slate-900/40 lg:hidden"
          onClick={() => setMenuOpen(false)}
          aria-hidden="true"
        />
      )}
      <nav
        aria-label="Modules"
        className={`fixed inset-y-0 left-0 z-50 flex w-72 max-w-[85vw] flex-col overflow-y-auto bg-pharvo-700 p-4 text-white transition-transform print:hidden lg:sticky lg:top-0 lg:h-screen lg:w-64 lg:translate-x-0 ${
          menuOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="mb-6 flex items-center gap-2">
          <img src="/logo.png" alt="" className="h-8 w-8 rounded" />
          <span className="flex-1 font-semibold">PHARVO</span>
          <button
            type="button"
            onClick={() => setMenuOpen(false)}
            aria-label="Fermer le menu"
            className="-m-2 rounded p-2 hover:bg-white/10 lg:hidden"
          >
            ✕
          </button>
        </div>
        <ul className="flex-1 space-y-1 text-sm">
          {visible.map((m) =>
            m.screen ? (
              <li key={m.label}>
                <button
                  type="button"
                  onClick={() => {
                    setScreen(m.screen!);
                    setMenuOpen(false);
                  }}
                  className={`w-full rounded px-2 py-2 text-left lg:py-1.5 ${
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
          <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1">
            <button
              type="button"
              onClick={() => setChangingEmail(true)}
              className="text-xs underline opacity-80 hover:opacity-100"
            >
              Mon adresse e-mail
            </button>
            <button
              type="button"
              onClick={() => setChangingPassword(true)}
              className="text-xs underline opacity-80 hover:opacity-100"
            >
              Changer mon mot de passe
            </button>
            <button
              type="button"
              onClick={() => void logout()}
              className="text-xs underline opacity-80 hover:opacity-100"
            >
              Se déconnecter
            </button>
          </div>
        </div>
      </nav>
      {changingEmail && (
        <EmailModal current={me.email ?? null} onClose={() => setChangingEmail(false)} />
      )}
      {changingPassword && <PasswordModal onClose={() => setChangingPassword(false)} />}
      <main className="min-w-0 flex-1 p-4 sm:p-6 lg:p-8 print:p-0">
        {me.isOwner && me.email === null && (
          <div className="mb-6">
            <Notice>
              Ajoutez votre adresse e-mail pour vous connecter plus simplement et retrouver votre
              accès en cas de mot de passe oublié.{' '}
              <button
                type="button"
                className="font-medium underline"
                onClick={() => setChangingEmail(true)}
              >
                Ajouter mon adresse
              </button>
            </Notice>
          </div>
        )}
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
