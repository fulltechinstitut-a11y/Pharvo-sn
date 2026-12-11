import { z } from 'zod';
import { cashCountDeclarationSchema, cashGap, closeCashSessionSchema } from './cash';
import { approverSchema } from './sales';

/**
 * Passation de caisse (sprint S8, ADR-0013). La caisse ne ferme pas : la session du sortant se
 * termine et celle de l'entrant commence, sur le même poste, dans la même opération.
 * Le sortant compte le tiroir sans voir le montant attendu ; l'entrant recompte sans voir le
 * chiffre du sortant. Si les deux comptes diffèrent, l'entrant accepte « avec réserve » et
 * l'explique. L'écart avec le montant attendu reste au sortant ; l'entrant devient responsable
 * de ce qu'il a compté.
 */

export const handoverSchema = z
  .object({
    /** Identifiants choisis par le poste : un renvoi n'enregistre pas deux passations. */
    clientHandoverId: z.string().uuid(),
    /** Session de caisse de l'entrant, ouverte par la passation. */
    clientSessionId: z.string().uuid(),
    outgoing: closeCashSessionSchema,
    /** Identifiant et PIN (ou mot de passe) de l'entrant, saisis sur le poste. */
    incomingUser: approverSchema,
    /** L'entrant ne reprend que les espèces : il ne rapproche pas les paiements électroniques. */
    incoming: cashCountDeclarationSchema,
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.clientHandoverId === v.clientSessionId) {
      ctx.addIssue({
        code: 'custom',
        path: ['clientSessionId'],
        message: 'Identifiants identiques',
      });
    }
    const note = v.incoming.note?.trim() ?? '';
    if (v.incoming.countedXof !== v.outgoing.countedXof && note.length < 3) {
      ctx.addIssue({
        code: 'custom',
        path: ['incoming', 'note'],
        message: 'Les deux comptes diffèrent : expliquez la réserve',
      });
    }
  });
export type HandoverInput = z.infer<typeof handoverSchema>;

export const HANDOVER_STATUSES = ['accepted', 'reserved'] as const;
export type HandoverStatus = (typeof HANDOVER_STATUSES)[number];
export const HANDOVER_STATUS_LABELS: Record<HandoverStatus, string> = {
  accepted: 'Acceptée',
  reserved: 'Acceptée avec réserve',
};

export interface HandoverOutcome {
  /** Écart du sortant : compté par lui − attendu. */
  outgoingGapXof: number;
  /** Différence entre les deux comptes : entrant − sortant (0 si d'accord). */
  countDifferenceXof: number;
  status: HandoverStatus;
}

/** Résultat d'une passation : écart du sortant, différence de comptage, réserve. */
export function handoverOutcome(
  expectedXof: number,
  outgoingCountedXof: number,
  incomingCountedXof: number,
  incomingNote: string | null,
): HandoverOutcome {
  const countDifferenceXof = incomingCountedXof - outgoingCountedXof;
  return {
    outgoingGapXof: cashGap(outgoingCountedXof, expectedXof),
    countDifferenceXof,
    status:
      countDifferenceXof !== 0 || (incomingNote?.trim() ?? '') !== '' ? 'reserved' : 'accepted',
  };
}

/** Journée de Dakar (UTC+0, sans heure d'été) : bornes [début, fin[ d'une date AAAA-MM-JJ. */
export const dayInputSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Date attendue AAAA-MM-JJ')
  .refine((d) => {
    const t = new Date(`${d}T00:00:00Z`);
    return !Number.isNaN(t.getTime()) && t.toISOString().slice(0, 10) === d;
  }, 'Date invalide');
export function dakarDayBounds(day: string): { from: Date; to: Date } {
  if (!dayInputSchema.safeParse(day).success) throw new RangeError('Date invalide');
  const from = new Date(`${day}T00:00:00Z`);
  return { from, to: new Date(from.getTime() + 86_400_000) };
}
