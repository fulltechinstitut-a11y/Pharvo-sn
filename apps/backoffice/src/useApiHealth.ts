import { useEffect, useState } from 'react';

export type ApiState = 'loading' | 'ok' | 'degraded' | 'unreachable';

export function useApiHealth(): ApiState {
  const [state, setState] = useState<ApiState>('loading');
  useEffect(() => {
    let cancelled = false;
    fetch('/api/health')
      .then((r) => r.json() as Promise<{ status: 'ok' | 'degraded' }>)
      .then((body) => !cancelled && setState(body.status))
      .catch(() => !cancelled && setState('unreachable'));
    return () => {
      cancelled = true;
    };
  }, []);
  return state;
}
