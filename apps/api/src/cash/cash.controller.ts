import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import {
  anomalyNoteSchema,
  cashDrawerInputSchema,
  cashDrawerStatusSchema,
  cashMovementInputSchema,
  cashMovementSettingsSchema,
  closeCashSessionSchema,
  dayInputSchema,
  handoverSchema,
  openCashSessionSchema,
  posSettingsSchema,
  shiftsSettingSchema,
} from '@pharvo/domain';
import { z } from 'zod';
import { PermissionsService } from '../access/permissions.service';
import { ForbiddenError, NotFoundError, ValidationError } from '../common/errors';
import { parseBody } from '../common/validation';
import type { AuthContext } from '../identity/auth.types';
import { CurrentAuth } from '../identity/decorators';
import { AnomalyService } from './anomaly.service';
import { CashMovementsService } from './cash-movements.service';
import { CashService } from './cash.service';
import { HandoverService } from './handover.service';

const uuid = z.string().uuid();

/**
 * Caisse H24 (C-01, C-05 à C-07). Ouvrir / fermer sa session : cash_session:create.
 * Consulter les sessions : cash_session:view (portée « own » : les siennes). Caisses et délai de
 * verrouillage : settings:configure. Le délai est lisible par tout poste connecté.
 */
@Controller('cash')
export class CashController {
  constructor(
    private readonly cash: CashService,
    private readonly handovers: HandoverService,
    private readonly perms: PermissionsService,
    private readonly anomalies: AnomalyService,
    private readonly movements: CashMovementsService,
  ) {}

  /**
   * Entrées, sorties et dépôts (ADR-0020). Réglages lisibles par qui fait ou valide un mouvement ;
   * modifiables avec settings:configure.
   */
  @Get('movements/settings')
  async movementSettings(@CurrentAuth() auth: AuthContext) {
    await this.perms.requireAny(auth, [
      { module: 'cash_movement', action: 'create' },
      { module: 'cash_movement', action: 'validate' },
      { module: 'cash_movement', action: 'view' },
      { module: 'settings', action: 'configure' },
    ]);
    return this.movements.settings(auth);
  }

  @Post('movements/settings')
  async updateMovementSettings(@CurrentAuth() auth: AuthContext, @Body() body: unknown) {
    await this.perms.require(auth, 'settings', 'configure');
    return this.movements.updateSettings(auth, parseBody(cashMovementSettingsSchema, body));
  }

  /** Mouvement dans ma session ouverte, sur ce poste ; la permission est contrôlée au service. */
  @Post('movements')
  async createMovement(@CurrentAuth() auth: AuthContext, @Body() body: unknown) {
    return this.movements.create(auth, parseBody(cashMovementInputSchema, body));
  }

  /**
   * Mouvements : d'une session (sessionId) ou les derniers. cash_movement:view ou
   * cash_session:view (portée « all » ou « team ») ; sinon, avec cash_movement:create, les siens.
   */
  @Get('movements')
  async listMovements(
    @CurrentAuth() auth: AuthContext,
    @Query('sessionId') sessionId?: string,
    @Query('limit') limit?: string,
  ) {
    if (sessionId && !uuid.safeParse(sessionId).success) {
      throw new NotFoundError('Session introuvable');
    }
    const n = limit === undefined || limit === '' ? 100 : Number(limit);
    if (!Number.isSafeInteger(n) || n < 1) throw new ValidationError('Pagination invalide');
    await this.perms.requireAny(auth, [
      { module: 'cash_movement', action: 'view' },
      { module: 'cash_movement', action: 'validate' },
      { module: 'cash_session', action: 'view' },
      { module: 'cash_movement', action: 'create' },
    ]);
    const sessions = await this.perms.check(auth, 'cash_session', 'view');
    const all =
      auth.isOwner ||
      (await this.perms.check(auth, 'cash_movement', 'view')).allowed ||
      (await this.perms.check(auth, 'cash_movement', 'validate')).allowed ||
      (sessions.allowed && sessions.scope !== 'own');
    return this.movements.list(auth, {
      sessionId,
      createdBy: all ? undefined : auth.userId,
      limit: Math.min(n, 500),
    });
  }

  @Get('settings')
  settings(@CurrentAuth() auth: AuthContext) {
    return this.cash.settings(auth);
  }

  @Post('settings')
  async updateSettings(@CurrentAuth() auth: AuthContext, @Body() body: unknown) {
    await this.perms.require(auth, 'settings', 'configure');
    return this.cash.updateSettings(auth, parseBody(posSettingsSchema, body).lockMinutes);
  }

  /** Shifts et heures de relais (ADR-0016) : lus par tout poste via GET /cash/settings. */
  @Post('settings/shifts')
  async updateShifts(@CurrentAuth() auth: AuthContext, @Body() body: unknown) {
    await this.perms.require(auth, 'settings', 'configure');
    return this.cash.updateShifts(auth, parseBody(shiftsSettingSchema, body).shifts);
  }

  /** Liste des caisses : pour ouvrir sa session (poste) ou les gérer (back-office). */
  @Get('drawers')
  async drawers(@CurrentAuth() auth: AuthContext) {
    await this.perms.requireAny(auth, [
      { module: 'cash_session', action: 'create' },
      { module: 'cash_session', action: 'view' },
      { module: 'settings', action: 'configure' },
    ]);
    return this.cash.listDrawers(auth);
  }

  /** Postes de caisse actifs : pour ouvrir sa session depuis le back-office (ADR-0034). */
  @Get('devices')
  async devices(@CurrentAuth() auth: AuthContext) {
    await this.perms.require(auth, 'cash_session', 'create');
    return this.cash.listPosDevices(auth);
  }

  @Post('drawers')
  async createDrawer(@CurrentAuth() auth: AuthContext, @Body() body: unknown) {
    await this.perms.require(auth, 'settings', 'configure');
    return this.cash.createDrawer(auth, parseBody(cashDrawerInputSchema, body).name);
  }

  @Post('drawers/:id/status')
  async drawerStatus(
    @CurrentAuth() auth: AuthContext,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    await this.perms.require(auth, 'settings', 'configure');
    if (!uuid.safeParse(id).success) throw new NotFoundError('Caisse introuvable');
    const { status, reason } = parseBody(cashDrawerStatusSchema, body);
    return this.cash.setDrawerStatus(auth, id, status, reason);
  }

  /** Ma session ouverte (null si aucune). */
  @Get('sessions/current')
  async current(@CurrentAuth() auth: AuthContext) {
    await this.perms.require(auth, 'cash_session', 'create');
    return (await this.cash.current(auth)) ?? null;
  }

  @Post('sessions')
  async open(@CurrentAuth() auth: AuthContext, @Body() body: unknown) {
    await this.perms.require(auth, 'cash_session', 'create');
    return this.cash.open(auth, parseBody(openCashSessionSchema, body));
  }

  @Post('sessions/current/close')
  async close(@CurrentAuth() auth: AuthContext, @Body() body: unknown) {
    await this.perms.require(auth, 'cash_session', 'create');
    return this.cash.close(auth, parseBody(closeCashSessionSchema, body));
  }

  /** Passation (S8) : le sortant compte, l'entrant s'identifie et recompte, sur ce poste. */
  @Post('sessions/current/handover')
  async handover(@CurrentAuth() auth: AuthContext, @Body() body: unknown) {
    await this.perms.require(auth, 'cash_session', 'create');
    await this.perms.require(auth, 'handover', 'create');
    return this.handovers.handover(auth, parseBody(handoverSchema, body));
  }

  @Get('handovers')
  async listHandovers(@CurrentAuth() auth: AuthContext, @Query('limit') limit?: string) {
    const decision = await this.perms.requireAny(auth, [
      { module: 'cash_session', action: 'view' },
      { module: 'handover', action: 'view' },
    ]);
    const n = limit === undefined || limit === '' ? 20 : Number(limit);
    if (!Number.isSafeInteger(n) || n < 1) throw new ValidationError('Pagination invalide');
    return this.handovers.list(auth, {
      onlyMine: decision.scope === 'own',
      limit: Math.min(n, 200),
    });
  }

  /** Rapport de journée (clôture journalière sans fermer les caisses). */
  @Get('day-report')
  async dayReport(@CurrentAuth() auth: AuthContext, @Query('day') day?: string) {
    const decision = await this.perms.require(auth, 'cash_session', 'view');
    if (decision.scope === 'own') {
      throw new ForbiddenError(
        'Le rapport de journée couvre toutes les caisses : droit insuffisant',
      );
    }
    if (day && !dayInputSchema.safeParse(day).success) {
      throw new ValidationError('Date attendue AAAA-MM-JJ');
    }
    // Sans date : la journée de caisse en cours (elle suit le premier relais, ADR-0016).
    return this.handovers.dayReport(auth, day || null);
  }

  /**
   * Anomalies de caisse (ADR-0014). Toutes : cash_session:view (portée « all » ou « team ») ou
   * cash_session:validate. Sinon, avec cash_session:create : celles qui vous concernent.
   */
  @Get('anomalies')
  async listAnomalies(
    @CurrentAuth() auth: AuthContext,
    @Query('status') status?: string,
    @Query('limit') limit?: string,
  ) {
    const onlyMine = await this.anomalyScopeIsOwn(auth);
    if (status !== undefined && status !== '' && status !== 'open' && status !== 'resolved') {
      throw new ValidationError('Statut inconnu');
    }
    const n = limit === undefined || limit === '' ? 50 : Number(limit);
    if (!Number.isSafeInteger(n) || n < 1) throw new ValidationError('Pagination invalide');
    return this.anomalies.list(auth, {
      status: status === 'open' || status === 'resolved' ? status : undefined,
      onlyMine,
      limit: Math.min(n, 200),
    });
  }

  /** Justification par la personne responsable de la session. */
  @Post('anomalies/:id/justify')
  async justifyAnomaly(
    @CurrentAuth() auth: AuthContext,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    await this.perms.require(auth, 'cash_session', 'create');
    if (!uuid.safeParse(id).success) throw new NotFoundError('Anomalie introuvable');
    return this.anomalies.justify(auth, id, parseBody(anomalyNoteSchema, body).note);
  }

  /** Conclusion par une personne habilitée, non concernée (le titulaire peut toujours). */
  @Post('anomalies/:id/resolve')
  async resolveAnomaly(
    @CurrentAuth() auth: AuthContext,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    await this.perms.require(auth, 'cash_session', 'validate');
    if (!uuid.safeParse(id).success) throw new NotFoundError('Anomalie introuvable');
    return this.anomalies.resolve(auth, id, parseBody(anomalyNoteSchema, body).note, true);
  }

  private async anomalyScopeIsOwn(auth: AuthContext): Promise<boolean> {
    const validate = await this.perms.check(auth, 'cash_session', 'validate');
    if (validate.allowed) return false;
    const view = await this.perms.check(auth, 'cash_session', 'view');
    if (view.allowed && view.scope !== 'own') return false;
    await this.perms.requireAny(auth, [
      { module: 'cash_session', action: 'view' },
      { module: 'cash_session', action: 'create' },
    ]);
    return true;
  }

  @Get('sessions')
  async list(
    @CurrentAuth() auth: AuthContext,
    @Query('status') status?: string,
    @Query('limit') limit?: string,
  ) {
    const decision = await this.perms.require(auth, 'cash_session', 'view');
    if (status !== undefined && status !== '' && status !== 'open' && status !== 'closed') {
      throw new ValidationError('Statut inconnu');
    }
    const n = limit === undefined || limit === '' ? 50 : Number(limit);
    if (!Number.isSafeInteger(n) || n < 1) throw new ValidationError('Pagination invalide');
    return this.cash.list(auth, {
      status: status === 'open' || status === 'closed' ? status : undefined,
      onlyMine: decision.scope === 'own',
      limit: Math.min(n, 200),
    });
  }

  @Get('sessions/:id')
  async get(@CurrentAuth() auth: AuthContext, @Param('id') id: string) {
    const decision = await this.perms.require(auth, 'cash_session', 'view');
    if (!uuid.safeParse(id).success) throw new NotFoundError('Session introuvable');
    const session = await this.cash.get(auth, id);
    if (!session || (decision.scope === 'own' && session.userId !== auth.userId)) {
      throw new NotFoundError('Session introuvable');
    }
    return session;
  }
}
