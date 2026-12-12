import { Module } from '@nestjs/common';
import { IdentityModule } from '../identity/identity.module';
import { JournalModule } from '../journal/journal.module';
import { PricingModule } from '../pricing/pricing.module';
import { CatalogController, InventoryController, StockController } from './catalog.controllers';
import { CatalogService } from './catalog.service';
import { InventoryService } from './inventory.service';
import { StockAdjustmentsService } from './stock-adjustments.service';
import { StockService } from './stock.service';

@Module({
  imports: [JournalModule, IdentityModule, PricingModule],
  controllers: [CatalogController, StockController, InventoryController],
  providers: [CatalogService, StockService, StockAdjustmentsService, InventoryService],
  exports: [CatalogService, StockService],
})
export class CatalogModule {}
