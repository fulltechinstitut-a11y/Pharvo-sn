import { useState, type FormEvent } from 'react';
import { post } from '../api';
import type { Me } from '../types';
import { Button, ErrorBox, Field, Modal, inputClass, useAction } from '../ui';

/**
 * Remplacement de son propre mot de passe (ADR-0017). Les autres sessions du compte sont
 * fermées par le serveur ; celle-ci reste ouverte.
 */
export function PasswordForm({
  provisional,
  onDone,
}: {
  provisional: boolean;
  onDone: () => void;
}) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const { busy, error, setError, run } = useAction();

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (next !== confirm) return setError('Les deux nouveaux mots de passe sont différents');
    if (next === current)
      return setError('Le nouveau mot de passe doit être différent de l’ancien');
    void run(async () => {
      await post('/auth/password', { currentPassword: current, newPassword: next });
      onDone();
    });
  };

  return (
    <form onSubmit={submit} className="space-y-4">
      <Field label={provisional ? 'Mot de passe provisoire' : 'Mot de passe actuel'}>
        <input
          type="password"
          autoComplete="current-password"
          className={inputClass}
          required
          value={current}
          onChange={(e) => setCurrent(e.target.value)}
        />
      </Field>
      <Field
        label="Nouveau mot de passe"
        hint="10 caractères minimum, avec des lettres et des chiffres. Connu de vous seul(e)."
      >
        <input
          type="password"
          autoComplete="new-password"
          className={inputClass}
          required
          minLength={10}
          value={next}
          onChange={(e) => setNext(e.target.value)}
        />
      </Field>
      <Field label="Confirmer le nouveau mot de passe">
        <input
          type="password"
          autoComplete="new-password"
          className={inputClass}
          required
          value={confirm}
          onChange={(e) => setConfirm(e.target.value)}
        />
      </Field>
      <ErrorBox error={error} />
      <Button type="submit" className="w-full" disabled={busy}>
        {busy ? 'Enregistrement…' : 'Enregistrer le nouveau mot de passe'}
      </Button>
    </form>
  );
}

/** Écran imposé tant que le mot de passe est provisoire. */
export function ForcedPasswordChange({
  me,
  onDone,
  onLogout,
}: {
  me: Me;
  onDone: () => void;
  onLogout: () => void;
}) {
  return (
    <div className="flex min-h-screen items-center justify-center bg-gradient-to-br from-pharvo-700 to-pharvo-600 p-4">
      <div className="w-full max-w-sm rounded-xl bg-white p-8 shadow-2xl">
        <div className="mb-6 flex items-center gap-3">
          <img src="/logo.png" alt="" className="h-10 w-10 rounded" />
          <div className="text-lg font-semibold text-pharvo-700">PHARVO</div>
        </div>
        <h1 className="text-xl font-semibold text-slate-900">Choisissez votre mot de passe</h1>
        <p className="mt-1 text-sm text-slate-600">
          {me.fullName}, votre mot de passe actuel vous a été donné par quelqu’un d’autre.
          Remplacez-le par un mot de passe que vous seul(e) connaissez.
        </p>
        <div className="mt-6">
          <PasswordForm provisional onDone={onDone} />
        </div>
        <button
          type="button"
          onClick={onLogout}
          className="mt-4 w-full text-center text-sm text-slate-500 underline"
        >
          Se déconnecter
        </button>
      </div>
    </div>
  );
}

/** Depuis le menu : changer son mot de passe à tout moment. */
export function PasswordModal({ onClose }: { onClose: () => void }) {
  const [done, setDone] = useState(false);
  return (
    <Modal title="Changer mon mot de passe" onClose={onClose}>
      {done ? (
        <>
          <p className="text-sm text-slate-700">
            Mot de passe changé. Vos autres appareils connectés avec ce compte ont été déconnectés.
          </p>
          <Button className="w-full" onClick={onClose}>
            Fermer
          </Button>
        </>
      ) : (
        <PasswordForm provisional={false} onDone={() => setDone(true)} />
      )}
    </Modal>
  );
}
