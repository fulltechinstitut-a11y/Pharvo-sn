import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import {
  aisleInputSchema,
  aisleStatusSchema,
  inventoryCancelSchema,
  inventoryCountSchema,
  inventoryOpenSchema,
  inventoryValidateSchema,
  lotInputSchema,
  MOVEMENT_RULES,
  MOVEMENT_TYPES,
  movementInputSchema,
  productInputSchema,
  SENSITIVE_REQUEST_STATUSES,
  sensitiveDecisionSchema,
  stockAdjustmentSettingsSchema,
} from '@pharvo/domain';
import { z } from 'zod';
import { NotFoundError, ValidationError } from '../common/errors';
import { parseBody } from '../common/validation';
import { PermissionsService } from '../access/permissions.service';
import type { AuthContext } from '../identity/auth.types';
import { CurrentAuth } from '../identity/decorators';
import { AislesService } from './aisles.service';
import { CatalogService } from './catalog.service';
import { InventoryService } from './inventory.service';
import { StockAdjustmentsService } from './stock-adjustments.service';
import { StockService } from './stock.service';

const uuid = z.string().uuid();
const reason = z.string().trim().min(3).max(500);

function idParam(value: string): string {
  if (!uuid.safeParse(value).success) throw new NotFoundError('Ressource introuvable');
  return value;
}

function optionalUuid(value: string | undefined, name: string): string | undefined {
  if (value === undefined || value === '') return undefined;
  if (!uuid.safeParse(value).success) throw new ValidationError(`${name} invalide`);
  return value;
}

function intQuery(value: string | undefined, fallback: number, max: number): number {
  if (value === undefined || value === '') return fallback;
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < 0) throw new ValidationError('Pagination invalide');
  return Math.min(n, max);
}

/**
 * Catalogue (F-01, F-08). Consultation : stock:view. Fiche produit et familles : stock:configure.
 * Changement de prix d'un produit existant : discount_price:validate (opération sensible).
 */
@Controller('catalog')
export class CatalogController {
  constructor(
    private readonly catalog: CatalogService,
    private readonly perms: PermissionsService,
  ) {}

  @Get('families')
  async families(@CurrentAuth() auth: AuthContext) {
    await this.perms.require(auth, 'stock', 'view');
    return this.catalog.families(auth);
  }

  @Post('families')
  async createFamily(@CurrentAuth() auth: AuthContext, @Body() body: unknown) {
    await this.perms.require(auth, 'stock', 'configure');
    const { name } = parseBody(z.object({ name: z.string().trim().min(1).max(60) }), body);
    return this.catalog.createFamily(auth, name);
  }

  @Post('families/:id')
  @HttpCode(204)
  async renameFamily(
    @CurrentAuth() auth: AuthContext,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    await this.perms.require(auth, 'stock', 'configure');
    const { name } = parseBody(z.object({ name: z.string().trim().min(1).max(60) }), body);
    await this.catalog.renameFamily(auth, idParam(id), name);
  }

  @Post('families/:id/archive')
  @HttpCode(204)
  async archiveFamily(@CurrentAuth() auth: AuthContext, @Param('id') id: string) {
    await this.perms.require(auth, 'stock', 'configure');
    await this.catalog.archiveFamily(auth, idParam(id));
  }

  @Get('products')
  async list(
    @CurrentAuth() auth: AuthContext,
    @Query('q') q?: string,
    @Query('familyId') familyId?: string,
    @Query('aisleId') aisleId?: string,
    @Query('status') status?: string,
    @Query('alert') alert?: string,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ) {
    // La caisse cherche les produits à vendre : stock:view ou sales:create.
    await this.perms.requireAny(auth, [
      { module: 'stock', action: 'view' },
      { module: 'sales', action: 'create' },
    ]);
    const st = z
      .enum(['active', 'archived', 'all'])
      .optional()
      .safeParse(status || undefined);
    const al = z
      .enum(['low', 'over', 'soon', 'expired'])
      .optional()
      .safeParse(alert || undefined);
    if (!st.success || !al.success) throw new ValidationError('Filtre invalide');
    return this.catalog.list(auth, {
      q: q?.slice(0, 100),
      familyId: optionalUuid(familyId, 'Famille'),
      aisleId: aisleId === 'none' ? 'none' : optionalUuid(aisleId, 'Rayon'),
      status: st.data,
      alert: al.data,
      limit: intQuery(limit, 100, 500),
      offset: intQuery(offset, 0, 1_000_000),
    });
  }

  @Get('products/:id')
  async get(@CurrentAuth() auth: AuthContext, @Param('id') id: string) {
    await this.perms.require(auth, 'stock', 'view');
    return this.catalog.get(auth, idParam(id));
  }

  @Get('products/:id/history')
  async history(@CurrentAuth() auth: AuthContext, @Param('id') id: string) {
    await this.perms.require(auth, 'stock', 'view');
    return this.catalog.history(auth, idParam(id));
  }

  @Get('barcodes/:code')
  async byBarcode(@CurrentAuth() auth: AuthContext, @Param('code') code: string) {
    await this.perms.requireAny(auth, [
      { module: 'stock', action: 'view' },
      { module: 'sales', action: 'create' },
    ]);
    return this.catalog.byBarcode(auth, code);
  }

  @Post('products')
  async create(@CurrentAuth() auth: AuthContext, @Body() body: unknown) {
    await this.perms.require(auth, 'stock', 'configure');
    return this.catalog.create(auth, parseBody(productInputSchema, body));
  }

  @Post('products/:id')
  @HttpCode(200)
  async update(@CurrentAuth() auth: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    await this.perms.require(auth, 'stock', 'configure');
    const input = parseBody(z.object({ product: productInputSchema, reason }).strict(), body);
    const current = await this.catalog.get(auth, idParam(id));
    if (current.salePriceXof !== input.product.salePriceXof) {
      await this.perms.require(auth, 'discount_price', 'validate');
    }
    return this.catalog.update(auth, id, input.product, input.reason);
  }

  @Post('products/:id/archive')
  @HttpCode(200)
  async archive(@CurrentAuth() auth: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    await this.perms.require(auth, 'stock', 'configure');
    const input = parseBody(z.object({ reason }), body);
    return this.catalog.archive(auth, idParam(id), input.reason);
  }
}

/**
 * Stock : lots et mouvements typés. Aucun point d'entrée ne permet de saisir un solde.
 * Création de lot et mouvements manuels : stock:create. Régularisation et casse au-delà du seuil
 * (ou régularisation sans stock:validate) : demande à valider par une autre personne avec
 * stock:validate (S9, ADR-0022).
 */
@Controller('stock')
export class StockController {
  constructor(
    private readonly stock: StockService,
    private readonly adjustments: StockAdjustmentsService,
    private readonly perms: PermissionsService,
  ) {}

  @Get('adjustments/settings')
  async adjustmentSettings(@CurrentAuth() auth: AuthContext) {
    await this.perms.requireAny(auth, [
      { module: 'stock', action: 'create' },
      { module: 'stock', action: 'validate' },
      { module: 'settings', action: 'configure' },
    ]);
    return this.adjustments.settings(auth);
  }

  @Post('adjustments/settings')
  async updateAdjustmentSettings(@CurrentAuth() auth: AuthContext, @Body() body: unknown) {
    await this.perms.require(auth, 'settings', 'configure');
    return this.adjustments.updateSettings(auth, parseBody(stockAdjustmentSettingsSchema, body));
  }

  @Get('adjustment-requests')
  async adjustmentRequests(@CurrentAuth() auth: AuthContext, @Query('status') status?: string) {
    await this.perms.requireAny(auth, [
      { module: 'stock', action: 'validate' },
      { module: 'stock', action: 'view' },
    ]);
    const s = z
      .enum(SENSITIVE_REQUEST_STATUSES)
      .optional()
      .safeParse(status || undefined);
    if (!s.success) throw new ValidationError('Statut inconnu');
    return this.adjustments.list(auth, { status: s.data });
  }

  @Post('adjustment-requests/:id/decision')
  async decideAdjustment(
    @CurrentAuth() auth: AuthContext,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    await this.perms.require(auth, 'stock', 'validate');
    if (!z.string().uuid().safeParse(id).success) throw new NotFoundError('Demande introuvable');
    return this.adjustments.decide(auth, id, parseBody(sensitiveDecisionSchema, body));
  }

  @Get('overview')
  async overview(@CurrentAuth() auth: AuthContext) {
    await this.perms.require(auth, 'stock', 'view');
    return this.stock.overview(auth);
  }

  @Get('movement-types')
  async types(@CurrentAuth() auth: AuthContext) {
    await this.perms.require(auth, 'stock', 'view');
    return MOVEMENT_TYPES.map((t) => ({ type: t, ...MOVEMENT_RULES[t] }));
  }

  @Get('movements')
  async movements(
    @CurrentAuth() auth: AuthContext,
    @Query('productId') productId?: string,
    @Query('type') type?: string,
    @Query('limit') limit?: string,
  ) {
    await this.perms.require(auth, 'stock', 'view');
    const t = z
      .enum(MOVEMENT_TYPES)
      .optional()
      .safeParse(type || undefined);
    if (!t.success) throw new ValidationError('Type de mouvement invalide');
    return this.stock.movements(auth, {
      productId: optionalUuid(productId, 'Produit'),
      type: t.data,
      limit: intQuery(limit, 100, 500),
    });
  }

  @Post('lots')
  async createLot(@CurrentAuth() auth: AuthContext, @Body() body: unknown) {
    await this.perms.require(auth, 'stock', 'create');
    const input = parseBody(
      lotInputSchema.extend({
        openingQuantity: z.number().int().min(1).max(1_000_000).optional(),
      }),
      body,
    );
    const { openingQuantity, ...lot } = input;
    return this.stock.createLot(auth, lot, openingQuantity);
  }

  @Post('movements')
  async record(@CurrentAuth() auth: AuthContext, @Body() body: unknown) {
    const peek = z.object({ type: z.enum(MOVEMENT_TYPES) }).safeParse(body);
    // La permission dépend du type : vérifiée avant toute autre validation du corps.
    await this.perms.require(
      auth,
      'stock',
      peek.success ? MOVEMENT_RULES[peek.data.type].action : 'create',
    );
    return this.adjustments.record(auth, parseBody(movementInputSchema, body));
  }
}

/**
 * Inventaire avec gel de zone (S12, ADR-0028). Ouverture, revue, validation et abandon :
 * stock:validate. Feuille de comptage et comptage (aveugle) : stock:create. Liste : stock:view.
 */
@Controller('inventories')
export class InventoryController {
  constructor(
    private readonly inventory: InventoryService,
    private readonly perms: PermissionsService,
  ) {}

  @Get()
  async list(@CurrentAuth() auth: AuthContext) {
    await this.perms.require(auth, 'stock', 'view');
    return this.inventory.list(auth);
  }

  @Get('locations')
  async locations(@CurrentAuth() auth: AuthContext) {
    await this.perms.require(auth, 'stock', 'view');
    return this.inventory.locations(auth);
  }

  @Post()
  async open(@CurrentAuth() auth: AuthContext, @Body() body: unknown) {
    await this.perms.require(auth, 'stock', 'validate');
    return this.inventory.open(auth, parseBody(inventoryOpenSchema, body));
  }

  @Get(':id/sheet')
  async sheet(@CurrentAuth() auth: AuthContext, @Param('id') id: string) {
    await this.perms.require(auth, 'stock', 'create');
    return this.inventory.sheet(auth, idParam(id));
  }

  @Post(':id/counts')
  async count(@CurrentAuth() auth: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    await this.perms.require(auth, 'stock', 'create');
    return this.inventory.count(auth, idParam(id), parseBody(inventoryCountSchema, body));
  }

  @Get(':id/review')
  async review(@CurrentAuth() auth: AuthContext, @Param('id') id: string) {
    await this.perms.require(auth, 'stock', 'validate');
    return this.inventory.review(auth, idParam(id));
  }

  @Post(':id/validate')
  async validate(@CurrentAuth() auth: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    await this.perms.require(auth, 'stock', 'validate');
    return this.inventory.validate(auth, idParam(id), parseBody(inventoryValidateSchema, body));
  }

  @Post(':id/cancel')
  async cancel(@CurrentAuth() auth: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    await this.perms.require(auth, 'stock', 'validate');
    const { reason } = parseBody(inventoryCancelSchema, body);
    return this.inventory.cancel(auth, idParam(id), reason);
  }
}

/**
 * Rayons (ADR-0031) : consultation stock:view ; création, modification et désactivation
 * stock:configure, comme les familles et la fiche produit. Aucune route n'écrit de stock.
 */
@Controller('catalog/aisles')
export class AislesController {
  constructor(
    private readonly aisles: AislesService,
    private readonly perms: PermissionsService,
  ) {}

  @Get()
  async list(@CurrentAuth() auth: AuthContext) {
    await this.perms.require(auth, 'stock', 'view');
    return this.aisles.list(auth);
  }

  @Get('overview')
  async overview(@CurrentAuth() auth: AuthContext) {
    await this.perms.require(auth, 'stock', 'view');
    return this.aisles.overview(auth);
  }

  @Post()
  async create(@CurrentAuth() auth: AuthContext, @Body() body: unknown) {
    await this.perms.require(auth, 'stock', 'configure');
    return this.aisles.create(auth, parseBody(aisleInputSchema, body));
  }

  @Post(':id')
  @HttpCode(200)
  async update(@CurrentAuth() auth: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    await this.perms.require(auth, 'stock', 'configure');
    return this.aisles.update(auth, idParam(id), parseBody(aisleInputSchema, body));
  }

  @Post(':id/status')
  @HttpCode(200)
  async setStatus(
    @CurrentAuth() auth: AuthContext,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    await this.perms.require(auth, 'stock', 'configure');
    const { status } = parseBody(aisleStatusSchema, body);
    return this.aisles.setStatus(auth, idParam(id), status);
  }
}
