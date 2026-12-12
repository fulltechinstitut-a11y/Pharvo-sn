import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { offlineRecordSchema, offlineRejectSchema } from '@pharvo/domain';
import { PermissionsService } from '../access/permissions.service';
import { z } from 'zod';
import { NotFoundError, ValidationError } from '../common/errors';
import { parseBody } from '../common/validation';
import type { AuthContext } from '../identity/auth.types';
import { CurrentAuth } from '../identity/decorators';
import { OfflineIssuesService } from './offline-issues.service';

function idParam(value: string): string {
  if (!z.string().uuid().safeParse(value).success) {
    throw new NotFoundError('Vente hors-ligne introuvable');
  }
  return value;
}

/**
 * Ventes hors-ligne à résoudre (ADR-0024). Consulter : offline_sales:view ou :validate.
 * Décider : offline_sales:validate, jamais pour une vente que l'on a faite.
 */
@Controller('offline-sales')
export class OfflineIssuesController {
  constructor(
    private readonly issues: OfflineIssuesService,
    private readonly perms: PermissionsService,
  ) {}

  @Get()
  async list(
    @CurrentAuth() auth: AuthContext,
    @Query('status') status?: string,
    @Query('limit') limit?: string,
  ) {
    await this.perms.requireAny(auth, [
      { module: 'offline_sales', action: 'view' },
      { module: 'offline_sales', action: 'validate' },
    ]);
    if (status !== undefined && status !== 'pending' && status !== 'all') {
      throw new ValidationError('Filtre inconnu');
    }
    const n = limit === undefined || limit === '' ? 100 : Number(limit);
    if (!Number.isSafeInteger(n) || n < 1 || n > 500)
      throw new ValidationError('Pagination invalide');
    return this.issues.list(auth, { pending: status === 'pending', limit: n });
  }

  @Get(':id')
  async get(@CurrentAuth() auth: AuthContext, @Param('id') id: string) {
    await this.perms.requireAny(auth, [
      { module: 'offline_sales', action: 'view' },
      { module: 'offline_sales', action: 'validate' },
    ]);
    return this.issues.get(auth, idParam(id));
  }

  @Post(':id/record')
  @HttpCode(200)
  record(@CurrentAuth() auth: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    return this.issues.record(auth, idParam(id), parseBody(offlineRecordSchema, body ?? {}));
  }

  @Post(':id/reject')
  @HttpCode(200)
  reject(@CurrentAuth() auth: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    return this.issues.reject(auth, idParam(id), parseBody(offlineRejectSchema, body));
  }
}
