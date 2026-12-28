import {
  ELECTRONIC_METHODS,
  PAYMENT_METHOD_LABELS,
  type ElectronicAmounts,
  type ElectronicMethod,
} from '@pharvo/domain';
import { Field, inputClass } from '../ui';

/** Montant saisi (espaces acceptés) ; null si vide ou invalide. */
export const toInt = (v: string) => {
  const n = Number(v.replace(/\s/g, ''));
  return v.trim() === '' || !Number.isSafeInteger(n) || n < 0 ? null : n;
};

export type ElectronicInput = Record<ElectronicMethod, string>;
export const EMPTY_ELECTRONIC: ElectronicInput = { wave: '', orange_money: '', card: '' };

/** Montants électroniques déclarés : vide = 0 ; null si une saisie est invalide. */
export function parseElectronic(v: ElectronicInput): ElectronicAmounts | null {
  const out = { wave: 0, orange_money: 0, card: 0 };
  for (const m of ELECTRONIC_METHODS) {
    const n = v[m].trim() === '' ? 0 : toInt(v[m]);
    if (n === null) return null;
    out[m] = n;
  }
  return out;
}

export function AmountField({
  label,
  hint,
  value,
  onChange,
}: {
  label: string;
  hint?: string;
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <Field label={label} hint={hint}>
      <input
        className={inputClass}
        inputMode="numeric"
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
    </Field>
  );
}

export function ElectronicFields({
  value,
  onChange,
}: {
  value: ElectronicInput;
  onChange: (v: ElectronicInput) => void;
}) {
  return (
    <>
      {ELECTRONIC_METHODS.map((m) => (
        <Field key={m} label={`Total ${PAYMENT_METHOD_LABELS[m]} (F CFA)`}>
          <input
            className={inputClass}
            inputMode="numeric"
            placeholder="0"
            value={value[m]}
            onChange={(e) => onChange({ ...value, [m]: e.target.value })}
          />
        </Field>
      ))}
    </>
  );
}
