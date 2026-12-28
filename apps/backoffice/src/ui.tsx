import {
  useEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
} from 'react';
import { ApiError } from './api';

const DAKAR = new Intl.DateTimeFormat('fr-SN', {
  timeZone: 'Africa/Dakar',
  dateStyle: 'short',
  timeStyle: 'short',
});

/** Affichage à l'heure de Dakar (ADR-0003). */
export const formatDate = (iso: string | null | undefined): string =>
  iso ? DAKAR.format(new Date(iso)) : '—';

const XOF = new Intl.NumberFormat('fr-SN', { maximumFractionDigits: 0 });

/** Montant entier en francs CFA (XOF), sans décimales. */
export const formatXof = (n: number | null | undefined): string =>
  n === null || n === undefined ? '—' : `${XOF.format(n)} F CFA`;

/** Date calendaire « AAAA-MM-JJ » affichée « JJ/MM/AAAA ». */
export const formatDay = (day: string | null | undefined): string => {
  if (!day) return '—';
  const [y, m, d] = day.slice(0, 10).split('-');
  return `${d}/${m}/${y}`;
};

export function errorMessage(err: unknown): string {
  if (err instanceof ApiError) return err.message;
  return err instanceof Error ? err.message : 'Erreur inattendue';
}

type Variant = 'primary' | 'secondary' | 'danger' | 'ghost';
const VARIANTS: Record<Variant, string> = {
  primary: 'bg-pharvo-600 text-white hover:bg-pharvo-700 disabled:bg-slate-300',
  secondary:
    'bg-white text-slate-800 ring-1 ring-slate-300 hover:bg-slate-50 disabled:text-slate-400',
  danger: 'bg-red-600 text-white hover:bg-red-700 disabled:bg-slate-300',
  ghost: 'text-pharvo-700 hover:bg-pharvo-50 disabled:text-slate-400',
};

export function Button({
  variant = 'primary',
  className = '',
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant }) {
  return (
    <button
      type="button"
      {...props}
      className={`inline-flex items-center justify-center gap-1 rounded-md px-3 py-1.5 text-sm font-medium transition-colors disabled:cursor-not-allowed ${VARIANTS[variant]} ${className}`}
    />
  );
}

export function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <label className="block text-sm">
      <span className="mb-1 block font-medium text-slate-700">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-xs text-slate-500">{hint}</span>}
    </label>
  );
}

export const inputClass =
  'w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:border-pharvo-600 focus:ring-2 focus:ring-pharvo-600/20';

/** Mot de passe avec bouton « Afficher / Masquer », hors du libellé du champ. */
export function PasswordField({
  label,
  hint,
  ...props
}: { label: string; hint?: string } & Omit<InputHTMLAttributes<HTMLInputElement>, 'type'>) {
  const [shown, setShown] = useState(false);
  return (
    <div className="relative">
      <Field label={label} hint={hint}>
        <input
          {...props}
          type={shown ? 'text' : 'password'}
          autoCapitalize="none"
          spellCheck={false}
          className={inputClass}
        />
      </Field>
      <button
        type="button"
        onClick={() => setShown((v) => !v)}
        aria-label={`${shown ? 'Masquer' : 'Afficher'} : ${label}`}
        className="absolute right-0 top-0 text-xs font-medium leading-5 text-pharvo-700 underline"
      >
        {shown ? 'Masquer' : 'Afficher'}
      </button>
    </div>
  );
}

export function ErrorBox({ error }: { error: string | null }) {
  if (!error) return null;
  return (
    <p
      role="alert"
      className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700 ring-1 ring-red-200"
    >
      {error}
    </p>
  );
}

export function Notice({ children }: { children: ReactNode }) {
  return (
    <div className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900 ring-1 ring-amber-200">
      {children}
    </div>
  );
}

const BADGES = {
  green: 'bg-emerald-50 text-emerald-700 ring-emerald-200',
  amber: 'bg-amber-50 text-amber-800 ring-amber-200',
  red: 'bg-red-50 text-red-700 ring-red-200',
  slate: 'bg-slate-100 text-slate-600 ring-slate-200',
  teal: 'bg-pharvo-50 text-pharvo-700 ring-pharvo-200',
} as const;

export function Badge({
  tone = 'slate',
  children,
}: {
  tone?: keyof typeof BADGES;
  children: ReactNode;
}) {
  return (
    <span
      className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ring-1 ${BADGES[tone]}`}
    >
      {children}
    </span>
  );
}

export function PageHeader({
  title,
  subtitle,
  actions,
}: {
  title: string;
  subtitle?: string;
  actions?: ReactNode;
}) {
  return (
    <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
      <div>
        <h1 className="text-xl font-semibold text-slate-900 sm:text-2xl">{title}</h1>
        {subtitle && <p className="mt-1 max-w-2xl text-sm text-slate-600">{subtitle}</p>}
      </div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </div>
  );
}

/**
 * Couleurs des titres de cartes, tirées du logo : le vert des lettres, l'ambre et l'orange du « V »
 * et de l'arc, et leurs nuances. Deux voisines alternent vert et orange. Contraste du texte : 4,5
 * au moins.
 */
const TITLE_TONES = [
  { title: 'bg-[#014734] text-white', edge: 'border-t-[#014734]' },
  { title: 'bg-[#EC9604] text-[#00291D]', edge: 'border-t-[#EC9604]' },
  { title: 'bg-[#1F7A55] text-white', edge: 'border-t-[#1F7A55]' },
  { title: 'bg-[#C2460F] text-white', edge: 'border-t-[#C2460F]' },
  { title: 'bg-[#8CC5A8] text-[#00291D]', edge: 'border-t-[#8CC5A8]' },
  { title: 'bg-[#E77F04] text-[#00291D]', edge: 'border-t-[#E77F04]' },
  { title: 'bg-[#5E7A1F] text-white', edge: 'border-t-[#5E7A1F]' },
  { title: 'bg-[#FBD38A] text-[#00291D]', edge: 'border-t-[#FBD38A]' },
  { title: 'bg-[#8A3208] text-white', edge: 'border-t-[#8A3208]' },
] as const;

export const titleTone = (index: number) => TITLE_TONES[index % TITLE_TONES.length]!;

/** Forme des titres : un onglet accroché au bord gauche, arrondi à droite comme le « P » du logo. */
export const titleShape = 'rounded-r-full py-1.5 pr-5 font-semibold';

export function Card({ children, className = '' }: { children: ReactNode; className?: string }) {
  return (
    <div className={`rounded-lg bg-white shadow-sm ring-1 ring-slate-200 ${className}`}>
      {children}
    </div>
  );
}

/** Tableau simple ; les lignes vides affichent `empty`. */
export function Table({
  head,
  children,
  empty,
}: {
  head: string[];
  children: ReactNode;
  empty?: string;
}) {
  const rows = Array.isArray(children) ? children.filter(Boolean) : children;
  const isEmpty = Array.isArray(rows) && rows.length === 0;
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-sm">
        <thead className="border-b border-slate-200 text-xs uppercase tracking-wide text-slate-500">
          <tr>
            {head.map((h) => (
              <th key={h} className="px-4 py-2 font-medium">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {isEmpty ? (
            <tr>
              <td colSpan={head.length} className="px-4 py-8 text-center text-slate-500">
                {empty ?? 'Aucun élément'}
              </td>
            </tr>
          ) : (
            rows
          )}
        </tbody>
      </table>
    </div>
  );
}

export function Modal({
  title,
  onClose,
  children,
  wide = false,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  wide?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) {
      d.showModal?.();
      // showModal place le focus sur le premier bouton (Fermer) : on le rend au premier champ.
      d.querySelector<HTMLElement>('input:not([type=checkbox]), select, textarea')?.focus();
    }
  }, []);
  return (
    <dialog
      ref={ref}
      onClose={onClose}
      className={`m-auto max-h-[92dvh] w-[calc(100%-1.5rem)] overflow-y-auto rounded-lg p-0 shadow-xl backdrop:bg-slate-900/40 ${wide ? 'max-w-3xl' : 'max-w-md'}`}
    >
      <div className="sticky top-0 z-10 flex items-center justify-between border-b border-slate-200 bg-white px-4 py-3 sm:px-5">
        <h2 className="font-semibold">{title}</h2>
        <button
          type="button"
          onClick={onClose}
          aria-label="Fermer"
          className="-m-2 p-2 text-slate-400 hover:text-slate-700"
        >
          ✕
        </button>
      </div>
      <div className="space-y-4 p-4 sm:p-5">{children}</div>
    </dialog>
  );
}

/** Exécute une action asynchrone avec état « en cours » et message d'erreur. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (fn: () => Promise<unknown>): Promise<boolean> => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      return true;
    } catch (e) {
      setError(errorMessage(e));
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, setError, run };
}

/** Charge une ressource et la recharge à la demande. */
export function useResource<T>(loader: () => Promise<T>, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  useEffect(() => {
    let cancelled = false;
    setError(null);
    loader()
      .then((d) => !cancelled && setData(d))
      .catch((e: unknown) => !cancelled && setError(errorMessage(e)));
    return () => {
      cancelled = true;
    };
  }, [version, ...deps]);
  return { data, error, reload: () => setVersion((v) => v + 1) };
}

/** Demande un motif obligatoire (≥ 3 caractères) avant une action de gouvernance. */
export function ReasonModal({
  title,
  description,
  confirmLabel,
  danger = false,
  onConfirm,
  onClose,
}: {
  title: string;
  description?: ReactNode;
  confirmLabel: string;
  danger?: boolean;
  onConfirm: (reason: string) => Promise<unknown>;
  onClose: () => void;
}) {
  const [reason, setReason] = useState('');
  const { busy, error, run } = useAction();
  return (
    <Modal title={title} onClose={onClose}>
      {description && <div className="text-sm text-slate-600">{description}</div>}
      <Field label="Motif (obligatoire)" hint="Il sera conservé dans le journal avec votre nom.">
        <textarea
          className={inputClass}
          rows={3}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          autoFocus
        />
      </Field>
      <ErrorBox error={error} />
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onClose}>
          Annuler
        </Button>
        <Button
          variant={danger ? 'danger' : 'primary'}
          disabled={busy || reason.trim().length < 3}
          onClick={() => void run(() => onConfirm(reason.trim())).then((ok) => ok && onClose())}
        >
          {confirmLabel}
        </Button>
      </div>
    </Modal>
  );
}
