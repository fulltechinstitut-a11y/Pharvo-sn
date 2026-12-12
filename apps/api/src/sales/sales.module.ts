import { Module } from '@nestjs/common';
import { IdentityModule } from '../identity/identity.module';
import { JournalModule } from '../journal/journal.module';
import { PricingModule } from '../pricing/pricing.module';
import { OfflineSyncController } from './offline-sync.controller';
import { OfflineSyncService } from './offline-sync.service';
import { SalesController } from './sales.controller';
import { SalesService } from './sales.service';

@Module({
  imports: [JournalModule, IdentityModule, PricingModule],
  controllers: [SalesController, OfflineSyncController],
  providers: [SalesService, OfflineSyncService],
})
export class SalesModule {}
