import { evaluatePermission, type PermissionAction, type PermissionModule } from '@pharvo/domain';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { get, post, setUnauthorizedHandler, tokenStore } from './api';
import { deviceStore } from './device';
import type { EffectivePermissions, Me } from './types';

interface Session {
  me: Me;
  permissions: EffectivePermissions;
  /** L'écran n'affiche que les actions permises (B-05) ; l'API reste seule juge. */
  can: (module: PermissionModule, action: PermissionAction) => boolean;
  refresh: () => Promise<void>;
  logout: () => Promise<void>;
}

const SessionContext = createContext<Session | null>(null);

export function useSession(): Session {
  const s = useContext(SessionContext);
  if (!s) throw new Error('useSession hors de SessionProvider');
  return s;
}

export function SessionProvider({
  me,
  permissions,
  onRefresh,
  onLogout,
  children,
}: {
  me: Me;
  permissions: EffectivePermissions;
  onRefresh: () => Promise<void>;
  onLogout: () => Promise<void>;
  children: ReactNode;
}) {
  const value = useMemo<Session>(() => {
    const device = deviceStore.get();
    const activeGroupIds = permissions.activeGroups.map((g) => g.id);
    return {
      me,
      permissions,
      can: (module, action) =>
        permissions.isOwner ||
        evaluatePermission(permissions.permissions, module, action, {
          now: new Date(),
          deviceId: device?.id ?? '',
          activeGroupIds,
        }).allowed,
      refresh: onRefresh,
      logout: onLogout,
    };
  }, [me, permissions, onRefresh, onLogout]);
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export type AuthState =
  | { status: 'loading' }
  | { status: 'anonymous' }
  | { status: 'mfa_enrollment'; me: Me }
  | { status: 'mfa_verify'; me: Me }
  | { status: 'password_change'; me: Me }
  | { status: 'ready'; me: Me; permissions: EffectivePermissions };

/** État de connexion : relu au démarrage depuis la session du navigateur. */
export function useAuth() {
  const [state, setState] = useState<AuthState>({ status: 'loading' });

  const load = useCallback(async () => {
    if (!tokenStore.get()) return setState({ status: 'anonymous' });
    try {
      const me = await get<Me>('/auth/me');
      // Le serveur décide si le code à 6 chiffres est exigé (ADR-0033).
      if (me.isOwner && !me.mfaVerified)
        return setState({ status: me.mfaEnrolled ? 'mfa_verify' : 'mfa_enrollment', me });
      if (me.mustChangePassword) return setState({ status: 'password_change', me });
      const permissions = await get<EffectivePermissions>('/auth/permissions');
      setState({ status: 'ready', me, permissions });
    } catch {
      tokenStore.clear();
      setState({ status: 'anonymous' });
    }
  }, []);

  const logout = useCallback(async () => {
    try {
      await post('/auth/logout');
    } catch {
      /* session déjà fermée côté serveur */
    }
    tokenStore.clear();
    setState({ status: 'anonymous' });
  }, []);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      tokenStore.clear();
      setState({ status: 'anonymous' });
    });
    void load();
    return () => setUnauthorizedHandler(null);
  }, [load]);

  return { state, reload: load, logout };
}
