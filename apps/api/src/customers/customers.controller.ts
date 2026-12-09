import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import {
  creditRepaymentSchema,
  creditSettingsSchema,
  customerCreditLimitSchema,
  customerInputSchema,
} from '@pharvo/domain';
import { z } from 'zod';
import { PermissionsService } from '../access/permissions.service';
import { NotFoundError } from '../common/errors';
import { parseBody } from '../common/validation';
import type { AuthContext } from '../identity/auth.types';
import { CurrentAuth } from '../identity/decorators';
import { CustomersService, type CustomerFilter } from './customers.service';

const uuid = z.string().uuid();
const FILTERS: CustomerFilter[] = ['all', 'debtors', 'overdue'];

/**
 * Clients et crédit client (D-03, ADR-0012).
 * Consulter : customers:view. Créer / modifier une fiche, encaisser un remboursement :
 * customers:create. Plafond d'un client : customers:configure. Réglages : settings:configure.
 */
@Controller('customers')
export class CustomersController {
  constructor(
    private readonly customers: CustomersService,
    private readonly perms: PermissionsService,
  ) {}

  @Get('settings')
  async settings(@CurrentAuth() auth: AuthContext) {
    await this.perms.requireAny(auth, [
      { module: 'customers', action: 'view' },
      { module: 'settings', action: 'configure' },
    ]);
    return this.customers.settings(auth);
  }

  @Post('settings')
  async updateSettings(@CurrentAuth() auth: AuthContext, @Body() body: unknown) {
    await this.perms.require(auth, 'settings', 'configure');
    return this.customers.updateSettings(auth, parseBody(creditSettingsSchema, body));
  }

  @Get()
  async list(
    @CurrentAuth() auth: AuthContext,
    @Query('q') q?: string,
    @Query('filter') filter?: string,
    @Query('limit') limit?: string,
  ) {
    await this.perms.require(auth, 'customers', 'view');
    return this.customers.list(auth, {
      q: typeof q === 'string' ? q.slice(0, 80) : undefined,
      filter: FILTERS.includes(filter as CustomerFilter) ? (filter as CustomerFilter) : 'all',
      limit: limit ? Number(limit) || 50 : 50,
    });
  }

  @Post()
  async create(@CurrentAuth() auth: AuthContext, @Body() body: unknown) {
    await this.perms.require(auth, 'customers', 'create');
    return this.customers.create(auth, parseBody(customerInputSchema, body));
  }

  @Get(':id')
  async get(@CurrentAuth() auth: AuthContext, @Param('id') id: string) {
    await this.perms.require(auth, 'customers', 'view');
    return this.customers.get(auth, checkId(id));
  }

  @Post(':id')
  async update(@CurrentAuth() auth: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    await this.perms.require(auth, 'customers', 'create');
    return this.customers.update(auth, checkId(id), parseBody(customerInputSchema, body));
  }

  @Post(':id/credit-limit')
  async setLimit(@CurrentAuth() auth: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    await this.perms.require(auth, 'customers', 'configure');
    const input = parseBody(customerCreditLimitSchema, body);
    return this.customers.setLimit(auth, checkId(id), input.creditLimitXof, input.reason);
  }

  @Post(':id/repayments')
  async repay(@CurrentAuth() auth: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    await this.perms.require(auth, 'customers', 'create');
    return this.customers.repay(auth, checkId(id), parseBody(creditRepaymentSchema, body));
  }
}

function checkId(id: string): string {
  if (!uuid.safeParse(id).success) throw new NotFoundError('Client introuvable');
  return id;
}
