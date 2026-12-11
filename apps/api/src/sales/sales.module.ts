import { Module } from '@nestjs/common';
import { IdentityModule } from '../identity/identity.module';
import { JournalModule } from '../journal/journal.module';
import { PricingModule } from '../pricing/pricing.module';
import { SalesController } from './sales.controller';
import { SalesService } from './sales.service';

@Module({
  imports: [JournalModule, IdentityModule, PricingModule],
  controllers: [SalesController],
  providers: [SalesService],
})
export class SalesModule {}
