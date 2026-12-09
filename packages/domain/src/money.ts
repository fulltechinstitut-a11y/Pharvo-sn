/**
 * Montants en francs CFA (XOF), toujours représentés en entiers.
 * Le XOF n'a pas de subdivision : aucun flottant n'est autorisé dans les calculs.
 */
export type Xof = number & { readonly __brand: 'Xof' };

export function xof(value: number): Xof {
  if (!Number.isSafeInteger(value)) {
    throw new RangeError(`Montant XOF invalide (entier attendu) : ${value}`);
  }
  return value as Xof;
}

export function sumXof(values: readonly Xof[]): Xof {
  return xof(values.reduce<number>((acc, v) => acc + v, 0));
}

const formatter = new Intl.NumberFormat('fr-SN', {
  style: 'currency',
  currency: 'XOF',
  maximumFractionDigits: 0,
});

export function formatXof(value: Xof): string {
  return formatter.format(value);
}
