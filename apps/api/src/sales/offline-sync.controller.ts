import { Body, Controller, Headers, Post } from '@nestjs/common';
import { offlineSaleSchema } from '@pharvo/domain';
import { UnauthorizedError } from '../common/errors';
import { parseBody } from '../common/validation';
import type { RequestMeta } from '../identity/auth.types';
import { Meta, Public } from '../identity/decorators';
import { OfflineSyncService } from './offline-sync.service';

/**
 * Envoi de la file hors-ligne d'un poste de caisse (ADR-0023). Authentifié par le poste
 * (en-têtes x-pharvo-device et x-pharvo-device-secret), pas par une session de personne.
 */
@Controller('sync')
export class OfflineSyncController {
  constructor(private readonly sync: OfflineSyncService) {}

  @Public()
  @Post('sales')
  async pushSale(
    @Headers('x-pharvo-device') deviceId: string | undefined,
    @Headers('x-pharvo-device-secret') deviceSecret: string | undefined,
    @Body() body: unknown,
    @Meta() meta: RequestMeta,
  ) {
    if (!deviceId || !deviceSecret) {
      throw new UnauthorizedError('Poste non autorisé', 'device_not_authorized');
    }
    return this.sync.pushSale(deviceId, deviceSecret, parseBody(offlineSaleSchema, body), meta);
  }
}
