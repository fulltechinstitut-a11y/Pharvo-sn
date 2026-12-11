import { z } from 'zod';

/**
 * Shifts et heures de relais de l'officine (S8, PRD A-09 / C-04, ADR-0016). Jamais codés en
 * dur : le gérant les définit. La liste est ordonnée : le premier shift ouvre la « journée de
 * caisse », chaque shift se termine quand le suivant commence, le dernier au début du premier
 * (le lendemain). Sans shift, la journée de caisse va de minuit à minuit.
 * Heures de Dakar (UTC+0, sans heure d'été).
 */

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Heure attendue au format HH:MM');

/** Jours de la semaine, lundi = 1 … dimanche = 7 (ISO 8601). */
export const WEEKDAYS = [1, 2, 3, 4, 5, 6, 7] as const;
export const WEEKDAY_LABELS: Record<number, string> = {
  1: 'Lun',
  2: 'Mar',
  3: 'Mer',
  4: 'Jeu',
  5: 'Ven',
  6: 'Sam',
  7: 'Dim',
};

export const shiftSchema = z
  .object({
    name: z.string().trim().min(1, 'Nom obligatoire').max(40),
    /** Heure de relais : début du shift. */
    start: hhmm,
    /** Équipe habituellement de service (indicatif, ne donne aucun droit). */
    groupId: z.string().uuid().nullable().default(null),
    /** Jours de présence (indicatif) ; le rappel de relève ne sonne que ces jours-là. */
    days: z
      .array(z.number().int().min(1).max(7))
      .min(1, 'Au moins un jour')
      .max(7)
      .default([...WEEKDAYS]),
  })
  .strict();
export type Shift = z.infer<typeof shiftSchema>;
export type ShiftInput = z.input<typeof shiftSchema>;

export const MAX_SHIFTS = 8;

function toMinutes(v: string): number {
  const [h, m] = v.split(':').map(Number);
  return h! * 60 + m!;
}

/** Minutes écoulées depuis le début du premier shift (0 pour lui-même). */
function offsetFromFirst(first: string, start: string): number {
  return (toMinutes(start) - toMinutes(first) + 1440) % 1440;
}

export const shiftsSchema = z
  .array(shiftSchema)
  .max(MAX_SHIFTS, `${MAX_SHIFTS} shifts au plus`)
  .superRefine((shifts, ctx) => {
    const names = new Set<string>();
    shifts.forEach((s, i) => {
      const key = s.name.trim().toLowerCase();
      if (names.has(key)) {
        ctx.addIssue({ code: 'custom', path: [i, 'name'], message: 'Nom déjà utilisé' });
      }
      names.add(key);
      // Ordre de la journée : chaque relais après le précédent, sans faire deux fois le tour.
      if (i > 0) {
        const prev = offsetFromFirst(shifts[0]!.start, shifts[i - 1]!.start);
        const cur = offsetFromFirst(shifts[0]!.start, s.start);
        if (cur <= prev) {
          ctx.addIssue({
            code: 'custom',
            path: [i, 'start'],
            message: 'Les shifts se suivent dans l’ordre de la journée, sans se chevaucher',
          });
        }
      }
    });
  });

export const shiftsSettingSchema = z.object({ shifts: shiftsSchema }).strict();

const DAY_MS = 86_400_000;
const isoDay = (d: Date) => d.toISOString().slice(0, 10);

/** Début de la journée de caisse, en minutes après minuit (0 sans shift). */
export function cashDayStartMinutes(shifts: readonly Shift[]): number {
  return shifts.length ? toMinutes(shifts[0]!.start) : 0;
}

/** Bornes [début, fin[ de la journée de caisse d'une date AAAA-MM-JJ. */
export function cashDayBounds(day: string, shifts: readonly Shift[]): { from: Date; to: Date } {
  const midnight = new Date(`${day}T00:00:00Z`);
  if (Number.isNaN(midnight.getTime()) || isoDay(midnight) !== day) {
    throw new RangeError('Date invalide');
  }
  const from = new Date(midnight.getTime() + cashDayStartMinutes(shifts) * 60_000);
  return { from, to: new Date(from.getTime() + DAY_MS) };
}

/** Journée de caisse en cours à un instant (avant le premier relais : celle de la veille). */
export function cashDayOf(at: Date, shifts: readonly Shift[]): string {
  return isoDay(new Date(at.getTime() - cashDayStartMinutes(shifts) * 60_000));
}

export interface ShiftPeriod {
  index: number;
  name: string;
  groupId: string | null;
  from: Date;
  to: Date;
}

/** Périodes des shifts d'une journée de caisse, dans l'ordre. */
export function shiftPeriods(day: string, shifts: readonly Shift[]): ShiftPeriod[] {
  const { from } = cashDayBounds(day, shifts);
  const first = shifts[0]?.start ?? '00:00';
  return shifts.map((s, i) => {
    const start = offsetFromFirst(first, s.start);
    const end = i + 1 < shifts.length ? offsetFromFirst(first, shifts[i + 1]!.start) : 1440;
    return {
      index: i,
      name: s.name,
      groupId: s.groupId,
      from: new Date(from.getTime() + start * 60_000),
      to: new Date(from.getTime() + end * 60_000),
    };
  });
}

/** Jour ISO (1 = lundi … 7 = dimanche) d'un instant, à Dakar. */
export function isoWeekday(at: Date): number {
  const d = at.getUTCDay();
  return d === 0 ? 7 : d;
}

/**
 * Relève en cours : le shift qui commence depuis moins de `windowMinutes`, un jour de
 * présence. Le poste affiche alors un rappel ; rien n'est bloqué.
 */
export function relayDue(
  at: Date,
  shifts: readonly Shift[],
  windowMinutes = 15,
): { shift: Shift; startedMinutesAgo: number } | null {
  const now = at.getUTCHours() * 60 + at.getUTCMinutes();
  for (const s of shifts) {
    const ago = (now - toMinutes(s.start) + 1440) % 1440;
    if (ago < windowMinutes && s.days.includes(isoWeekday(at))) {
      return { shift: s, startedMinutesAgo: ago };
    }
  }
  return null;
}
