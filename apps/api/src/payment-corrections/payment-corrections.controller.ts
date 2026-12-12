import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import { paymentCorrectionInputSchema, paymentCorrectionSettingsSchema } from '@pharvo/domain';
import { z } from 'zod';
import { PermissionsService } from '../access/permissions.service';
import { NotFoundError, ValidationError } from '../common/errors';
import { parseBody } from '../common/validation';
import type { AuthContext } from '../identity/auth.types';
import { CurrentAuth } from '../identity/decorators';
import { PaymentCorrectionsService } from './payment-corrections.service';

const uuid = z.string().uuid();
const saleId = (id: string) => {
  if (!uuid.safeParse(id).success) throw new NotFoundError('Ticket introuvable');
  return id;
};

/**
 * Correction du moyen de paiement (ADR-0021). Corriger : payment_correction:create (contrôlé au
 * service). Voir toutes les corrections : view ou validate, ou cash_session:view hors portée
 * « own » ; sinon les siennes. Réglages : settings:configure.
 */
@Controller('payment-corrections')
export class PaymentCorrectionsController {
  constructor(
    private readonly corrections: PaymentCorrectionsService,
    private readonly perms: PermissionsService,
  ) {}

  @Get('settings')
  async settings(@CurrentAuth() auth: AuthContext) {
    await this.perms.requireAny(auth, [
      { module: 'payment_correction', action: 'create' },
      { module: 'payment_correction', action: 'validate' },
      { module: 'payment_correction', action: 'view' },
      { module: 'settings', action: 'configure' },
    ]);
    return this.corrections.settings(auth);
  }

  @Post('settings')
  async updateSettings(@CurrentAuth() auth: AuthContext, @Body() body: unknown) {
    await this.perms.require(auth, 'settings', 'configure');
    return this.corrections.updateSettings(auth, parseBody(paymentCorrectionSettingsSchema, body));
  }

  @Get('sales/:id')
  async forSale(@CurrentAuth() auth: AuthContext, @Param('id') id: string) {
    await this.perms.require(auth, 'payment_correction', 'create');
    return this.corrections.forSale(auth, saleId(id));
  }

  @Post('sales/:id')
  async create(@CurrentAuth() auth: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    return this.corrections.create(auth, saleId(id), parseBody(paymentCorrectionInputSchema, body));
  }

  @Get()
  async list(@CurrentAuth() auth: AuthContext, @Query('limit') limit?: string) {
    const n = limit === undefined || limit === '' ? 100 : Number(limit);
    if (!Number.isSafeInteger(n) || n < 1) throw new ValidationError('Pagination invalide');
    await this.perms.requireAny(auth, [
      { module: 'payment_correction', action: 'view' },
      { module: 'payment_correction', action: 'validate' },
      { module: 'cash_session', action: 'view' },
      { module: 'payment_correction', action: 'create' },
    ]);
    const sessions = await this.perms.check(auth, 'cash_session', 'view');
    const all =
      auth.isOwner ||
      (await this.perms.check(auth, 'payment_correction', 'view')).allowed ||
      (await this.perms.check(auth, 'payment_correction', 'validate')).allowed ||
      (sessions.allowed && sessions.scope !== 'own');
    return this.corrections.list(auth, {
      createdBy: all ? undefined : auth.userId,
      limit: Math.min(n, 500),
    });
  }
}
