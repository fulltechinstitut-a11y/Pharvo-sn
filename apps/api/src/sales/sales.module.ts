import { Module } from '@nestjs/common';
import { CatalogModule } from '../catalog/catalog.module';
import { IdentityModule } from '../identity/identity.module';
import { JournalModule } from '../journal/journal.module';
import { PricingModule } from '../pricing/pricing.module';
import { OfflineIssuesController } from './offline-issues.controller';
import { OfflineIssuesService } from './offline-issues.service';
import { OfflineSyncController } from './offline-sync.controller';
import { OfflineSyncService } from './offline-sync.service';
import { SalesController } from './sales.controller';
import { SalesService } from './sales.service';

@Module({
  imports: [JournalModule, IdentityModule, PricingModule, CatalogModule],
  controllers: [SalesController, OfflineSyncController, OfflineIssuesController],
  providers: [SalesService, OfflineSyncService, OfflineIssuesService],
  exports: [SalesService],
})
export class SalesModule {}
