import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import {
  RECEPTION_STATUSES,
  receptionInputSchema,
  supplierInputSchema,
  supplierReturnInputSchema,
} from '@pharvo/domain';
import { z } from 'zod';
import { PermissionsService } from '../access/permissions.service';
import { NotFoundError, ValidationError } from '../common/errors';
import { parseBody } from '../common/validation';
import type { AuthContext } from '../identity/auth.types';
import { CurrentAuth } from '../identity/decorators';
import { ReceptionsService } from './receptions.service';
import { SupplierReturnsService } from './supplier-returns.service';
import { SuppliersService } from './suppliers.service';

const uuid = z.string().uuid();
const reason = z.string().trim().min(3).max(500);
const version = z.number().int().positive();

function idParam(value: string): string {
  if (!uuid.safeParse(value).success) throw new NotFoundError('Ressource introuvable');
  return value;
}

function optionalUuid(value: string | undefined, name: string): string | undefined {
  if (value === undefined || value === '') return undefined;
  if (!uuid.safeParse(value).success) throw new ValidationError(`${name} invalide`);
  return value;
}

function limitQuery(value: string | undefined): number {
  if (value === undefined || value === '') return 100;
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < 1) throw new ValidationError('Pagination invalide');
  return Math.min(n, 500);
}

/** Fournisseurs (F-07). Consultation : reception:view. Fiche : reception:configure. */
@Controller('suppliers')
export class SuppliersController {
  constructor(
    private readonly suppliers: SuppliersService,
    private readonly perms: PermissionsService,
  ) {}

  @Get()
  async list(@CurrentAuth() auth: AuthContext, @Query('archived') archived?: string) {
    await this.perms.require(auth, 'reception', 'view');
    return this.suppliers.list(auth, archived === 'true');
  }

  @Get(':id')
  async get(@CurrentAuth() auth: AuthContext, @Param('id') id: string) {
    await this.perms.require(auth, 'reception', 'view');
    return this.suppliers.get(auth, idParam(id));
  }

  @Post()
  async create(@CurrentAuth() auth: AuthContext, @Body() body: unknown) {
    await this.perms.require(auth, 'reception', 'configure');
    return this.suppliers.create(auth, parseBody(supplierInputSchema, body));
  }

  @Post(':id')
  @HttpCode(200)
  async update(@CurrentAuth() auth: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    await this.perms.require(auth, 'reception', 'configure');
    const input = parseBody(z.object({ supplier: supplierInputSchema, reason }).strict(), body);
    return this.suppliers.update(auth, idParam(id), input.supplier, input.reason);
  }

  @Post(':id/archive')
  @HttpCode(200)
  async archive(@CurrentAuth() auth: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    await this.perms.require(auth, 'reception', 'configure');
    const input = parseBody(z.object({ reason }).strict(), body);
    return this.suppliers.archive(auth, idParam(id), input.reason);
  }
}

/**
 * Réceptions (F-02). Consultation : reception:view. Saisie et annulation d'un brouillon :
 * reception:create. Validation (entrée en stock) : reception:validate.
 */
@Controller('receptions')
export class ReceptionsController {
  constructor(
    private readonly receptions: ReceptionsService,
    private readonly perms: PermissionsService,
  ) {}

  @Get()
  async list(
    @CurrentAuth() auth: AuthContext,
    @Query('status') status?: string,
    @Query('supplierId') supplierId?: string,
    @Query('limit') limit?: string,
  ) {
    await this.perms.require(auth, 'reception', 'view');
    const st = z
      .enum(RECEPTION_STATUSES)
      .optional()
      .safeParse(status || undefined);
    if (!st.success) throw new ValidationError('Statut invalide');
    return this.receptions.list(auth, {
      status: st.data,
      supplierId: optionalUuid(supplierId, 'Fournisseur'),
      limit: limitQuery(limit),
    });
  }

  @Get(':id')
  async get(@CurrentAuth() auth: AuthContext, @Param('id') id: string) {
    await this.perms.require(auth, 'reception', 'view');
    return this.receptions.get(auth, idParam(id));
  }

  @Post()
  async create(@CurrentAuth() auth: AuthContext, @Body() body: unknown) {
    await this.perms.require(auth, 'reception', 'create');
    return this.receptions.create(auth, parseBody(receptionInputSchema, body));
  }

  @Post(':id')
  @HttpCode(200)
  async update(@CurrentAuth() auth: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    await this.perms.require(auth, 'reception', 'create');
    const input = parseBody(z.object({ reception: receptionInputSchema, version }).strict(), body);
    return this.receptions.update(auth, idParam(id), input.reception, input.version);
  }

  @Post(':id/validate')
  @HttpCode(200)
  async validate(@CurrentAuth() auth: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    await this.perms.require(auth, 'reception', 'validate');
    const input = parseBody(z.object({ version }).strict(), body);
    return this.receptions.validate(auth, idParam(id), input.version);
  }

  @Post(':id/cancel')
  @HttpCode(200)
  async cancel(@CurrentAuth() auth: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    await this.perms.require(auth, 'reception', 'create');
    const input = parseBody(z.object({ version, reason }).strict(), body);
    return this.receptions.cancel(auth, idParam(id), input.version, input.reason);
  }
}

/** Retours fournisseurs (F-07). Consultation : reception:view. Enregistrement : reception:validate. */
@Controller('supplier-returns')
export class SupplierReturnsController {
  constructor(
    private readonly returns: SupplierReturnsService,
    private readonly perms: PermissionsService,
  ) {}

  @Get()
  async list(
    @CurrentAuth() auth: AuthContext,
    @Query('supplierId') supplierId?: string,
    @Query('limit') limit?: string,
  ) {
    await this.perms.require(auth, 'reception', 'view');
    return this.returns.list(auth, {
      supplierId: optionalUuid(supplierId, 'Fournisseur'),
      limit: limitQuery(limit),
    });
  }

  @Post()
  async create(@CurrentAuth() auth: AuthContext, @Body() body: unknown) {
    await this.perms.require(auth, 'reception', 'validate');
    return this.returns.create(auth, parseBody(supplierReturnInputSchema, body));
  }
}
