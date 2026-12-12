import { Controller, Get, Param, Query } from '@nestjs/common';
import { DASHBOARD_PERIODS, INDICATOR_KEYS } from '@pharvo/domain';
import { z } from 'zod';
import { PermissionsService } from '../access/permissions.service';
import { NotFoundError, ValidationError } from '../common/errors';
import type { AuthContext } from '../identity/auth.types';
import { CurrentAuth } from '../identity/decorators';
import { DashboardService } from './dashboard.service';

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
