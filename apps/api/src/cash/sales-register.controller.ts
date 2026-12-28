import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import {
  dakarToday,
  dayInputSchema,
  salesRegisterCancelSchema,
  salesRegisterInputSchema,
} from '@pharvo/domain';
import { z } from 'zod';
import { PermissionsService } from '../access/permissions.service';
import { NotFoundError, ValidationError } from '../common/errors';
import { parseBody } from '../common/validation';
import type { AuthContext } from '../identity/auth.types';
import { CurrentAuth } from '../identity/decorators';
import { SalesRegisterService } from './sales-register.service';

/**
 * Registre des ventes (ADR-0035), tenu par qui gère une caisse. Inscrire : cash_session:create.
 * Lire : tout le registre avec cash_session:view (hors portée « own ») ou validate ; sinon ses
 * propres lignes. Annuler : l'auteur, ou cash_session:validate.
 */
@Controller('sales-register')
export class SalesRegisterController {
  constructor(
    private readonly register: SalesRegisterService,
    private readonly perms: PermissionsService,
  ) {}

  private canOpen(auth: AuthContext) {
    return this.perms.requireAny(auth, [
      { module: 'cash_session', action: 'create' },
      { module: 'cash_session', action: 'view' },
      { module: 'cash_session', action: 'validate' },
    ]);
  }

  @Get()
  async day(@CurrentAuth() auth: AuthContext, @Query('day') day?: string) {
    await this.canOpen(auth);
    if (day && !dayInputSchema.safeParse(day).success) {
      throw new ValidationError('Date attendue AAAA-MM-JJ');
    }
    return this.register.day(auth, day || dakarToday());
  }

  @Get('days')
  async days(@CurrentAuth() auth: AuthContext) {
    await this.canOpen(auth);
    return this.register.days(auth);
  }

  @Post()
  async create(@CurrentAuth() auth: AuthContext, @Body() body: unknown) {
    await this.perms.require(auth, 'cash_session', 'create');
    return this.register.create(auth, parseBody(salesRegisterInputSchema, body));
  }

  @Post(':id/cancel')
  async cancel(@CurrentAuth() auth: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    await this.canOpen(auth);
    if (!z.string().uuid().safeParse(id).success) {
      throw new NotFoundError('Ligne du registre introuvable');
    }
    return this.register.cancel(auth, id, parseBody(salesRegisterCancelSchema, body).reason);
  }
}
