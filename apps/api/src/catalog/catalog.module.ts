import { Module } from '@nestjs/common';
import { IdentityModule } from '../identity/identity.module';
import { JournalModule } from '../journal/journal.module';
import { PricingModule } from '../pricing/pricing.module';
import { AislesService } from './aisles.service';
import {
  AislesController,
  CatalogController,
  InventoryController,
  StockController,
} from './catalog.controllers';
import { CatalogService } from './catalog.service';
import { InventoryService } from './inventory.service';
import { StockAdjustmentsService } from './stock-adjustments.service';
import { StockService } from './stock.service';

@Module({
  imports: [JournalModule, IdentityModule, PricingModule],
  controllers: [CatalogController, AislesController, StockController, InventoryController],
  providers: [
    CatalogService,
    AislesService,
    StockService,
    StockAdjustmentsService,
    InventoryService,
  ],
  exports: [CatalogService, StockService],
})
export class CatalogModule {}
