import { useEffect, useState, type ReactElement } from 'react';
import { App } from './App';
import { AdminApp } from './screens/Admin';
import {
  ActivationPage,
  EmailConfirmPage,
  ForgotPasswordPage,
  ResetPasswordPage,
} from './screens/AccountLinks';
import { SignupPage } from './screens/Signup';
import { WhatsAppButton } from './WhatsAppButton';

const route = () => window.location.hash.replace(/^#/, '').split('?')[0] ?? '';

/**
 * Entrées de la même application : le back-office des officines (par défaut), l'inscription d'une
 * officine (#/inscription), les liens reçus par e-mail (activation, mot de passe, adresse) et
 * l'administration PHARVO (#/admin).
 */
const PUBLIC_PAGES: Record<string, () => ReactElement> = {
  '/inscription': SignupPage,
  '/activation': ActivationPage,
  '/mot-de-passe-oublie': ForgotPasswordPage,
  '/reinitialisation': ResetPasswordPage,
  '/email': EmailConfirmPage,
};

export function Root() {
  const [path, setPath] = useState(route);
  useEffect(() => {
    const on = () => setPath(route());
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  const Page = PUBLIC_PAGES[path];
  if (Page)
    return (
      <>
        <Page />
        <WhatsAppButton />
      </>
    );
  if (path.startsWith('/admin')) return <AdminApp />;
  return <App />;
}
