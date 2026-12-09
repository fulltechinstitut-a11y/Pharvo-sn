import { Module } from '@nestjs/common';
import { IdentityModule } from '../identity/identity.module';
import { JournalModule } from '../journal/journal.module';
import { CashController } from './cash.controller';
import { CashService } from './cash.service';
import { HandoverService } from './handover.service';

@Module({
  imports: [JournalModule, IdentityModule],
  controllers: [CashController],
  providers: [CashService, HandoverService],
})
export class CashModule {}
