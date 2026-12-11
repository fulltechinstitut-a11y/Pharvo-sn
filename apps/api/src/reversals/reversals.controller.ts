import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import {
  reversalRequestSchema,
  reversalSettingsSchema,
  SENSITIVE_REQUEST_STATUSES,
  sensitiveDecisionSchema,
} from '@pharvo/domain';
import { z } from 'zod';
import { PermissionsService } from '../access/permissions.service';
import { NotFoundError, ValidationError } from '../common/errors';
import { parseBody } from '../common/validation';
import type { AuthContext } from '../identity/auth.types';
import { CurrentAuth } from '../identity/decorators';
import { ReversalsService } from './reversals.service';

const uuid = z.string().uuid();
const checkId = (id: string, what: string) => {
  if (!uuid.safeParse(id).success) throw new NotFoundError(`${what} introuvable`);
};

/**
 * Annulations, retours et validations en attente (PRD Epic E, B-04 ; ADR-0018).
 * Demander : cancellation:cancel. Valider ou refuser : cancellation:validate (jamais sa propre
 * demande). Réglages : settings:configure.
 */
@Controller('reversals')
export class ReversalsController {
  constructor(
    private readonly reversals: ReversalsService,
    private readonly perms: PermissionsService,
  ) {}

  @Get('settings')
  async settings(@CurrentAuth() auth: AuthContext) {
    await this.perms.requireAny(auth, [
      { module: 'settings', action: 'configure' },
      { module: 'cancellation', action: 'cancel' },
      { module: 'cancellation', action: 'validate' },
    ]);
    return this.reversals.settings(auth);
  }

  @Post('settings')
  async updateSettings(@CurrentAuth() auth: AuthContext, @Body() body: unknown) {
    await this.perms.require(auth, 'settings', 'configure');
    return this.reversals.updateSettings(auth, parseBody(reversalSettingsSchema, body));
  }

  @Get('sales/:saleId')
  async forSale(@CurrentAuth() auth: AuthContext, @Param('saleId') saleId: string) {
    await this.perms.require(auth, 'cancellation', 'cancel');
    checkId(saleId, 'Vente');
    return this.reversals.forSale(auth, saleId);
  }

  @Post('sales/:saleId')
  async request(
    @CurrentAuth() auth: AuthContext,
    @Param('saleId') saleId: string,
    @Body() body: unknown,
  ) {
    await this.perms.require(auth, 'cancellation', 'cancel');
    checkId(saleId, 'Vente');
    return this.reversals.request(auth, saleId, parseBody(reversalRequestSchema, body));
  }

  /** File des demandes : tout pour qui peut valider ou consulter, sinon ses propres demandes. */
  @Get()
  async list(@CurrentAuth() auth: AuthContext, @Query('status') status?: string) {
    if (status !== undefined && !(SENSITIVE_REQUEST_STATUSES as readonly string[]).includes(status))
      throw new ValidationError('Statut inconnu');
    const all =
      (await this.perms.check(auth, 'cancellation', 'validate')).allowed ||
      (await this.perms.check(auth, 'cancellation', 'view')).allowed;
    if (!all) await this.perms.require(auth, 'cancellation', 'cancel');
    return this.reversals.list(auth, {
      status: status as (typeof SENSITIVE_REQUEST_STATUSES)[number] | undefined,
      requestedBy: all ? undefined : auth.userId,
    });
  }

  @Post(':id/decision')
  async decide(@CurrentAuth() auth: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    await this.perms.require(auth, 'cancellation', 'validate');
    checkId(id, 'Demande');
    return this.reversals.decide(auth, id, parseBody(sensitiveDecisionSchema, body));
  }
}
