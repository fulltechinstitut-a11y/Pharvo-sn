import { EXPORT_FORMAT_LABELS, EXPORT_FORMATS, EXPORT_MAX_ROWS } from '@pharvo/domain';
import { download } from '../api';
import { useSession } from '../session';
import { Button, ErrorBox, useAction } from '../ui';

/**
 * Boutons d'export CSV / Excel / PDF (S11, ADR-0027), visibles avec le droit « Tableau de bord
 * et rapports — Exporter ». `path` est l'adresse de l'export sans le format ; chaque export est
 * tracé au journal côté serveur.
 */
export function ExportButtons({ path }: { path: string }) {
  const { me, can } = useSession();
  const action = useAction();
  if (!me.isOwner && !can('reports', 'export')) return null;
  const sep = path.includes('?') ? '&' : '?';
  return (
    <div className="space-y-2">
      <div
        className="flex flex-wrap items-center gap-2"
        title={`Jusqu’à ${EXPORT_MAX_ROWS.toLocaleString('fr-FR')} lignes, avec date d’extraction, période, auteur et filtres`}
      >
        <span className="text-xs text-slate-500">Exporter :</span>
        {EXPORT_FORMATS.map((f) => (
          <Button
            key={f}
            variant="secondary"
            disabled={action.busy}
            onClick={() => void action.run(() => download(`${path}${sep}format=${f}`))}
          >
            {EXPORT_FORMAT_LABELS[f]}
          </Button>
        ))}
      </div>
      <ErrorBox error={action.error} />
    </div>
  );
}
