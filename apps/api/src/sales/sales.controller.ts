import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import { saleInputSchema } from '@pharvo/domain';
import { z } from 'zod';
import { PermissionsService } from '../access/permissions.service';
import { NotFoundError, ValidationError } from '../common/errors';
import { parseBody } from '../common/validation';
import type { AuthContext } from '../identity/auth.types';
import { CurrentAuth } from '../identity/decorators';
import { SalesService } from './sales.service';

/**
 * Ventes au comptoir (D-01, D-02). Enregistrer : sales:create. Consulter : sales:view
 * (portée « own » : uniquement ses propres ventes). Ordonnance : sales:validate ou co-signature.
 */
@Controller('sales')
export class SalesController {
  constructor(
    private readonly sales: SalesService,
    private readonly perms: PermissionsService,
  ) {}

  @Post()
  async create(@CurrentAuth() auth: AuthContext, @Body() body: unknown) {
    await this.perms.require(auth, 'sales', 'create');
    return this.sales.create(auth, parseBody(saleInputSchema, body));
  }

  @Get()
  async list(
    @CurrentAuth() auth: AuthContext,
    @Query('limit') limit?: string,
    @Query('no') no?: string,
  ) {
    const decision = await this.perms.require(auth, 'sales', 'view');
    const n = limit === undefined || limit === '' ? 50 : Number(limit);
    if (!Number.isSafeInteger(n) || n < 1) throw new ValidationError('Pagination invalide');
    const saleNo = no === undefined || no === '' ? null : Number(no);
    if (saleNo !== null && (!Number.isSafeInteger(saleNo) || saleNo < 1)) {
      throw new ValidationError('Numéro de ticket invalide');
    }
    return this.sales.list(auth, Math.min(n, 200), decision.scope === 'own', saleNo);
  }

  @Get(':id')
  async get(@CurrentAuth() auth: AuthContext, @Param('id') id: string) {
    const decision = await this.perms.require(auth, 'sales', 'view');
    if (!z.string().uuid().safeParse(id).success) throw new NotFoundError('Vente introuvable');
    const sale = await this.sales.get(auth, id);
    if (decision.scope === 'own' && sale.createdById !== auth.userId) {
      throw new NotFoundError('Vente introuvable');
    }
    return sale;
  }
}
