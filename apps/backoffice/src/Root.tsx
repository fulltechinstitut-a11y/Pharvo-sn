import { useEffect, useState } from 'react';
import { App } from './App';
import { AdminApp } from './screens/Admin';
import { SignupPage } from './screens/Signup';
import { WhatsAppButton } from './WhatsAppButton';

const route = () => window.location.hash.replace(/^#/, '').split('?')[0] ?? '';

/**
 * Trois entrées dans la même application : le back-office des officines (par défaut),
 * l'inscription d'une officine (#/inscription) et l'administration PHARVO (#/admin).
 */
export function Root() {
  const [path, setPath] = useState(route);
  useEffect(() => {
    const on = () => setPath(route());
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  if (path.startsWith('/inscription'))
    return (
      <>
        <SignupPage />
        <WhatsAppButton />
      </>
    );
  if (path.startsWith('/admin')) return <AdminApp />;
  return <App />;
}
