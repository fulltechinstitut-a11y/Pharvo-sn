import { Controller, Get, Param, Query, Res } from '@nestjs/common';
import {
  COMPARE_BY,
  DASHBOARD_PERIODS,
  EXPORT_FORMATS,
  INDICATOR_KEYS,
  investigationQuerySchema,
  type InvestigationQuery,
} from '@pharvo/domain';
import { z } from 'zod';
import { PermissionsService } from '../access/permissions.service';
import { NotFoundError, ValidationError } from '../common/errors';
import type { AuthContext } from '../identity/auth.types';
import { CurrentAuth } from '../identity/decorators';
import { DashboardService } from './dashboard.service';
import { ExportService, type ExportFile } from './export.service';
import { InvestigationService } from './investigation.service';

const periodQuery = (period?: string, day?: string) => {
  const kind = z.enum(DASHBOARD_PERIODS).safeParse(period || 'day');
  if (!kind.success) throw new ValidationError('Période inconnue');
  if (day && !/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new ValidationError('Date invalide');
  return { kind: kind.data, day: day || null };
};

/**
 * Tableau de bord gérant (PRD Epic G ; ADR-0025). Droit « Tableau de bord et rapports —
 * Consulter » ; sa portée (toute l'officine, son équipe, soi) s'applique à chaque chiffre.
 */
@Controller()
export class DashboardController {
  constructor(
    private readonly dashboard: DashboardService,
    private readonly perms: PermissionsService,
  ) {}

  @Get('dashboard')
  async view(
    @CurrentAuth() auth: AuthContext,
    @Query('period') period?: string,
    @Query('day') day?: string,
  ) {
    const { scope } = await this.perms.require(auth, 'reports', 'view');
    const p = periodQuery(period, day);
    return this.dashboard.view(auth, scope, p.kind, p.day);
  }

  @Get('dashboard/:key/items')
  async items(
    @CurrentAuth() auth: AuthContext,
    @Param('key') key: string,
    @Query('period') period?: string,
    @Query('day') day?: string,
  ) {
    const { scope } = await this.perms.require(auth, 'reports', 'view');
    const k = z.enum(INDICATOR_KEYS).safeParse(key);
    if (!k.success) throw new NotFoundError('Indicateur inconnu');
    const p = periodQuery(period, day);
    return this.dashboard.items(auth, scope, k.data, p.kind, p.day);
  }

  @Get('operations/:id')
  async operation(@CurrentAuth() auth: AuthContext, @Param('id') id: string) {
    const { scope } = await this.perms.require(auth, 'reports', 'view');
    if (!z.string().uuid().safeParse(id).success) throw new NotFoundError('Opération introuvable');
    return this.dashboard.operation(auth, scope, id);
  }
}

/**
 * Investigation (S11, 2e lot ; ADR-0026) : recherche, filtres, raccourcis vers l'historique des
 * opérations sensibles et vue comparative. Même droit et même portée que le tableau de bord.
 */
@Controller('investigation')
export class InvestigationController {
  constructor(
    private readonly investigation: InvestigationService,
    private readonly perms: PermissionsService,
  ) {}

  @Get('search')
  async search(@CurrentAuth() auth: AuthContext, @Query() query: Record<string, unknown>) {
    const { scope } = await this.perms.require(auth, 'reports', 'view');
    return this.investigation.search(auth, scope, parseQuery(query));
  }

  @Get('compare')
  async compare(@CurrentAuth() auth: AuthContext, @Query() query: Record<string, unknown>) {
    const { scope } = await this.perms.require(auth, 'reports', 'view');
    const by = z.enum(COMPARE_BY).safeParse(query.by || 'group');
    if (!by.success) throw new ValidationError('Regroupement inconnu');
    return this.investigation.compare(auth, scope, by.data, parseQuery(query));
  }

  @Get('options')
  async options(@CurrentAuth() auth: AuthContext) {
    const { scope } = await this.perms.require(auth, 'reports', 'view');
    return this.investigation.options(auth, scope);
  }
}

function parseQuery(query: Record<string, unknown>): InvestigationQuery {
  const r = investigationQuerySchema.safeParse(query);
  if (!r.success) throw new ValidationError(r.error.issues[0]?.message ?? 'Filtre invalide');
  return r.data;
}

const formatOf = (format: unknown) => {
  const f = z.enum(EXPORT_FORMATS).safeParse(format);
  if (!f.success) throw new ValidationError('Format inconnu : csv, xlsx ou pdf');
  return f.data;
};

/** Réponse Fastify, réduite à ce qu'il faut pour poser les en-têtes du fichier. */
interface FastifyReply {
  header(name: string, value: string): FastifyReply;
}

const send = (reply: FastifyReply, file: ExportFile) => {
  reply
    .header('content-type', file.mime)
    .header('content-disposition', `attachment; filename="${file.fileName}"`)
    .header('cache-control', 'no-store');
  return file.body;
};

/**
 * Exports PDF / Excel / CSV (S11, 3e lot ; ADR-0027). Droit « Tableau de bord et rapports —
 * Exporter » ; sa portée s'applique aux lignes exportées. Chaque export est tracé au journal.
 */
@Controller('exports')
export class ExportsController {
  constructor(
    private readonly exports: ExportService,
    private readonly perms: PermissionsService,
  ) {}

  @Get('investigation')
  async investigation(
    @CurrentAuth() auth: AuthContext,
    @Query() query: Record<string, unknown>,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const { scope } = await this.perms.require(auth, 'reports', 'export');
    const file = await this.exports.investigationSearch(
      auth,
      scope,
      parseQuery(query),
      formatOf(query.format),
    );
    return send(reply, file);
  }

  @Get('compare')
  async compare(
    @CurrentAuth() auth: AuthContext,
    @Query() query: Record<string, unknown>,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const { scope } = await this.perms.require(auth, 'reports', 'export');
    const by = z.enum(COMPARE_BY).safeParse(query.by || 'group');
    if (!by.success) throw new ValidationError('Regroupement inconnu');
    const file = await this.exports.compare(
      auth,
      scope,
      by.data,
      parseQuery(query),
      formatOf(query.format),
    );
    return send(reply, file);
  }

  @Get('dashboard/:key')
  async indicator(
    @CurrentAuth() auth: AuthContext,
    @Param('key') key: string,
    @Query('format') format: string | undefined,
    @Query('period') period: string | undefined,
    @Query('day') day: string | undefined,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const { scope } = await this.perms.require(auth, 'reports', 'export');
    const k = z.enum(INDICATOR_KEYS).safeParse(key);
    if (!k.success) throw new NotFoundError('Indicateur inconnu');
    const p = periodQuery(period, day);
    const file = await this.exports.indicator(auth, scope, k.data, p.kind, p.day, formatOf(format));
    return send(reply, file);
  }
}
