import { Module } from '@nestjs/common';
import { IdentityModule } from '../identity/identity.module';
import { JournalModule } from '../journal/journal.module';
import { AnomalyService } from './anomaly.service';
import { CashMovementsService } from './cash-movements.service';
import { CashController } from './cash.controller';
import { CashService } from './cash.service';
import { HandoverService } from './handover.service';

@Module({
  imports: [JournalModule, IdentityModule],
  controllers: [CashController],
  providers: [CashService, HandoverService, AnomalyService, CashMovementsService],
  exports: [CashService],
})
export class CashModule {}
