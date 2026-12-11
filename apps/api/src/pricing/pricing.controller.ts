import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import {
  pricingSettingsSchema,
  SENSITIVE_REQUEST_STATUSES,
  sensitiveDecisionSchema,
} from '@pharvo/domain';
import { z } from 'zod';
import { PermissionsService } from '../access/permissions.service';
import { NotFoundError, ValidationError } from '../common/errors';
import { parseBody } from '../common/validation';
import type { AuthContext } from '../identity/auth.types';
import { CurrentAuth } from '../identity/decorators';
import { PricingService } from './pricing.service';

const uuid = z.string().uuid();
const checkId = (id: string, what: string) => {
  if (!uuid.safeParse(id).success) throw new NotFoundError(`${what} introuvable`);
};

/**
 * Remises et prix (PRD Epic E, B-04 ; ADR-0019).
 * Réglages : lecture par qui vend ou valide, modification : settings:configure.
 * Changements de prix en attente : discount_price:validate ou discount_price:view ; décision :
 * discount_price:validate, jamais sur sa propre demande. Historique d'un prix : stock:view.
 */
@Controller('pricing')
export class PricingController {
  constructor(
    private readonly pricing: PricingService,
    private readonly perms: PermissionsService,
  ) {}

  @Get('settings')
  async settings(@CurrentAuth() auth: AuthContext) {
    await this.perms.requireAny(auth, [
      { module: 'settings', action: 'configure' },
      { module: 'sales', action: 'create' },
      { module: 'discount_price', action: 'cancel' },
      { module: 'discount_price', action: 'validate' },
    ]);
    return this.pricing.settings(auth);
  }

  @Post('settings')
  async updateSettings(@CurrentAuth() auth: AuthContext, @Body() body: unknown) {
    await this.perms.require(auth, 'settings', 'configure');
    return this.pricing.updateSettings(auth, parseBody(pricingSettingsSchema, body));
  }

  @Get('price-changes')
  async list(@CurrentAuth() auth: AuthContext, @Query('status') status?: string) {
    await this.perms.requireAny(auth, [
      { module: 'discount_price', action: 'validate' },
      { module: 'discount_price', action: 'view' },
    ]);
    if (
      status !== undefined &&
      status !== '' &&
      !SENSITIVE_REQUEST_STATUSES.includes(status as never)
    ) {
      throw new ValidationError('Statut inconnu');
    }
    return this.pricing.list(auth, {
      status: status ? (status as (typeof SENSITIVE_REQUEST_STATUSES)[number]) : undefined,
    });
  }

  @Post('price-changes/:id/decision')
  async decide(@CurrentAuth() auth: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    await this.perms.require(auth, 'discount_price', 'validate');
    checkId(id, 'Demande');
    return this.pricing.decide(auth, id, parseBody(sensitiveDecisionSchema, body));
  }

  @Get('products/:id/prices')
  async history(@CurrentAuth() auth: AuthContext, @Param('id') id: string) {
    await this.perms.require(auth, 'stock', 'view');
    checkId(id, 'Produit');
    return this.pricing.history(auth, id);
  }
}
