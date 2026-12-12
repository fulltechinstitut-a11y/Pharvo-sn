import { Injectable } from '@nestjs/common';
import {
  DASHBOARD_PERIOD_LABELS,
  EXPORT_MAX_ROWS,
  EXPORT_MIME,
  exportFileName,
  exportMetadata,
  INDICATORS,
  INVESTIGATION_PRESET_LABELS,
  PAYMENT_METHOD_LABELS,
  SYNC_FILTER_LABELS,
  type CompareBy,
  type DashboardPeriodKind,
  type ExportFormat,
  type ExportKind,
  type ExportTable,
  type IndicatorKey,
  type InvestigationQuery,
} from '@pharvo/domain';
import { now } from '../access/permissions.service';
import { ValidationError } from '../common/errors';
import { DatabaseService } from '../database/database.service';
import type { AuthContext } from '../identity/auth.types';
import { governanceOp } from '../identity/governance';
import { JournalService } from '../journal/journal.service';
import { DashboardService } from './dashboard.service';
import { renderExport } from './export-render';
import { InvestigationService } from './investigation.service';
import type { DashboardScope } from './scope';

export interface ExportFile {
  fileName: string;
  mime: string;
  body: Buffer;
}

const TOO_MANY = `Plus de ${EXPORT_MAX_ROWS.toLocaleString('fr-FR')} lignes : réduisez la période ou ajoutez des filtres`;

const SCOPE_NOTE: Record<DashboardScope, string | null> = {
  all: null,
  team: 'Limité aux opérations de votre équipe',
  own: 'Limité à vos propres opérations',
};

const SYNC_TEXT = { online: 'En ligne', offline: 'Hors-ligne synchronisée', pending: 'En attente' };

/**
 * Exports PDF / Excel / CSV (S11, 3e lot ; ADR-0027). Chaque fichier porte ses métadonnées
 * d'extraction et chaque export est tracé au journal (`report.export`) : qui, quand, quel
 * format, quelle période, quels filtres, combien de lignes.
 */
@Injectable()
export class ExportService {
  constructor(
    private readonly db: DatabaseService,
    private readonly journal: JournalService,
    private readonly dashboard: DashboardService,
    private readonly investigation: InvestigationService,
  ) {}

  async investigationSearch(
    auth: AuthContext,
    scope: DashboardScope,
    q: InvestigationQuery,
    format: ExportFormat,
  ): Promise<ExportFile> {
    const r = await this.investigation.search(auth, scope, q, EXPORT_MAX_ROWS);
    if (r.truncated) throw new ValidationError(TOO_MANY);
    const filters = await this.describeFilters(auth, q);
    const table: ExportTable = {
      title: q.preset
        ? `Investigation — ${INVESTIGATION_PRESET_LABELS[q.preset]}`
        : 'Investigation',
      columns: [
        { key: 'at', label: 'Date', type: 'datetime' },
        { key: 'label', label: 'Opération', type: 'text' },
        { key: 'detail', label: 'Détail', type: 'text' },
        { key: 'author', label: 'Auteur', type: 'text' },
        { key: 'validator', label: 'Validé par', type: 'text' },
        { key: 'device', label: 'Poste', type: 'text' },
        { key: 'reason', label: 'Motif', type: 'text' },
        { key: 'sync', label: 'Synchronisation', type: 'text' },
        { key: 'amount', label: 'Montant (F CFA)', type: 'money' },
        { key: 'id', label: 'Identifiant', type: 'text' },
      ],
      rows: r.rows.map((x) => ({
        at: x.at,
        label: x.label,
        detail: x.detail,
        author: x.authorName,
        validator: x.validatorName,
        device: x.deviceName,
        reason: x.reason,
        sync: SYNC_TEXT[x.sync],
        amount: x.amountXof,
        id: x.ref.id,
      })),
      metadata: [],
    };
    return this.finish(auth, scope, 'investigation', format, table, r.firstDay, r.lastDay, filters);
  }

  async compare(
    auth: AuthContext,
    scope: DashboardScope,
    by: CompareBy,
    q: Pick<InvestigationQuery, 'firstDay' | 'lastDay'>,
    format: ExportFormat,
  ): Promise<ExportFile> {
    const r = await this.investigation.compare(auth, scope, by, q);
    const table: ExportTable = {
      title: by === 'group' ? 'Comparatif par équipe' : 'Comparatif par shift',
      columns: [
        { key: 'name', label: by === 'group' ? 'Équipe' : 'Shift', type: 'text' },
        { key: 'salesCount', label: 'Ventes', type: 'number' },
        { key: 'salesXof', label: 'Ventes (F CFA)', type: 'money' },
        { key: 'reversalsCount', label: 'Annulations et retours', type: 'number' },
        { key: 'reversalsXof', label: 'Annulations et retours (F CFA)', type: 'money' },
        { key: 'discountsCount', label: 'Remises', type: 'number' },
        { key: 'discountsXof', label: 'Remises (F CFA)', type: 'money' },
        { key: 'gapsCount', label: 'Écarts', type: 'number' },
        { key: 'shortXof', label: 'Manquants (F CFA)', type: 'money' },
        { key: 'overXof', label: 'Excédents (F CFA)', type: 'money' },
      ],
      rows: r.rows.map((x) => ({ ...x })),
      metadata: [],
    };
    const notes = [
      `Écarts contestés (passation avec réserve), non attribués : ${r.unattributedGaps.count} · ${r.unattributedGaps.gapXof} F CFA`,
      by === 'group'
        ? 'Chaque opération compte pour l’équipe de son auteur au moment où elle a été faite'
        : 'Chaque opération compte pour le shift pendant lequel elle a été faite',
    ];
    return this.finish(
      auth,
      scope,
      'compare',
      format,
      table,
      r.firstDay,
      r.lastDay,
      [{ label: 'Regroupement', value: by === 'group' ? 'par équipe' : 'par shift' }],
      notes,
    );
  }

  async indicator(
    auth: AuthContext,
    scope: DashboardScope,
    key: IndicatorKey,
    kind: DashboardPeriodKind,
    day: string | null,
    format: ExportFormat,
  ): Promise<ExportFile> {
    const view = await this.dashboard.view(auth, scope, kind, day);
    const rows = await this.dashboard.items(
      auth,
      scope,
      key,
      kind,
      view.period.day,
      EXPORT_MAX_ROWS + 1,
    );
    if (rows.length > EXPORT_MAX_ROWS) throw new ValidationError(TOO_MANY);
    const def = INDICATORS[key];
    const table: ExportTable = {
      title: `Tableau de bord — ${def.label}`,
      columns: [
        { key: 'at', label: 'Date', type: 'datetime' },
        { key: 'label', label: 'Libellé', type: 'text' },
        { key: 'detail', label: 'Détail', type: 'text' },
        { key: 'author', label: 'Auteur', type: 'text' },
        { key: 'device', label: 'Poste', type: 'text' },
        { key: 'status', label: 'Statut', type: 'text' },
        { key: 'amount', label: 'Montant (F CFA)', type: 'money' },
        { key: 'id', label: 'Identifiant', type: 'text' },
      ],
      rows: rows.map((x) => ({
        at: x.at,
        label: x.label,
        detail: x.detail,
        author: x.authorName,
        device: x.deviceName,
        status: x.pending ? 'Non définitif' : 'Définitif',
        amount: x.amountXof,
        id: x.ref.id,
      })),
      metadata: [],
    };
    const notes = [
      `Formule : ${def.formula}`,
      `Source : ${def.source}`,
      ...(def.periodic ? [] : ['Indicateur d’état : liste à l’instant de l’extraction']),
      ...(view.notDefinitive[key] ?? []).map((n) => `Chiffre non définitif : ${n}`),
    ];
    return this.finish(
      auth,
      scope,
      'indicator',
      format,
      table,
      view.period.firstDay,
      view.period.lastDay,
      [
        { label: 'Indicateur', value: def.label },
        { label: 'Période choisie', value: DASHBOARD_PERIOD_LABELS[kind] },
      ],
      notes,
    );
  }

  /** Métadonnées, trace au journal, rendu du fichier. */
  private async finish(
    auth: AuthContext,
    scope: DashboardScope,
    kind: ExportKind,
    format: ExportFormat,
    table: ExportTable,
    firstDay: string,
    lastDay: string,
    filters: { label: string; value: string }[],
    notes: string[] = [],
  ): Promise<ExportFile> {
    const extractedAt = now().toISOString();
    const names = await this.db.withTenant(auth.tenantId, async (client) => {
      const { rows } = await client.query<{ author: string; pharmacy: string }>(
        `SELECT u.full_name AS author, t.name AS pharmacy
         FROM users u JOIN tenants t ON t.id = u.tenant_id WHERE u.id = $1`,
        [auth.userId],
      );
      return rows[0]!;
    });
    const scopeNote = SCOPE_NOTE[scope];
    table.metadata = exportMetadata({
      pharmacyName: names.pharmacy,
      authorName: names.author,
      extractedAt,
      firstDay,
      lastDay,
      filters,
      rowCount: table.rows.length,
      notes: [...(scopeNote ? [scopeNote] : []), ...notes],
    });
    const body = await renderExport(table, format);
    await this.journal.append(
      auth.tenantId,
      governanceOp(auth, 'report.export', {
        kind,
        title: table.title,
        format,
        firstDay,
        lastDay,
        filters,
        rows: table.rows.length,
        scope,
      }),
    );
    return {
      fileName: exportFileName(table.title, firstDay, lastDay, format),
      mime: EXPORT_MIME[format],
      body,
    };
  }

  /** Filtres de recherche en clair, avec les noms plutôt que les identifiants. */
  private async describeFilters(
    auth: AuthContext,
    q: InvestigationQuery,
  ): Promise<{ label: string; value: string }[]> {
    const ids = [q.userId, q.deviceId, q.groupId, q.productId].filter((x): x is string => !!x);
    const names = new Map<string, string>();
    if (ids.length) {
      await this.db.withTenant(auth.tenantId, async (client) => {
        const { rows } = await client.query<{ id: string; name: string }>(
          `SELECT id, full_name AS name FROM users WHERE id = ANY($1::uuid[])
           UNION ALL SELECT id, name FROM devices WHERE id = ANY($1::uuid[])
           UNION ALL SELECT id, name FROM groups WHERE id = ANY($1::uuid[])
           UNION ALL SELECT id, name FROM products WHERE id = ANY($1::uuid[])`,
          [ids],
        );
        for (const r of rows) names.set(r.id, r.name);
      });
    }
    const n = (id: string) => names.get(id) ?? id;
    const out: { label: string; value: string }[] = [];
    if (q.q) out.push({ label: 'Recherche', value: q.q });
    if (q.preset) out.push({ label: 'Historique', value: INVESTIGATION_PRESET_LABELS[q.preset] });
    if (q.fromTime || q.toTime) {
      out.push({ label: 'Heures', value: `${q.fromTime ?? '00:00'} – ${q.toTime ?? '23:59'}` });
    }
    if (q.userId) out.push({ label: 'Auteur', value: n(q.userId) });
    if (q.deviceId) out.push({ label: 'Poste', value: n(q.deviceId) });
    if (q.groupId) out.push({ label: 'Équipe', value: n(q.groupId) });
    if (q.productId) out.push({ label: 'Produit', value: n(q.productId) });
    if (q.method) out.push({ label: 'Moyen de paiement', value: PAYMENT_METHOD_LABELS[q.method] });
    if (q.sync && q.sync !== 'all') {
      out.push({ label: 'Synchronisation', value: SYNC_FILTER_LABELS[q.sync] });
    }
    return out;
  }
}
