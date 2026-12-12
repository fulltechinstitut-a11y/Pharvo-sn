import { Module } from '@nestjs/common';
import { CashModule } from '../cash/cash.module';
import { IdentityModule } from '../identity/identity.module';
import { JournalModule } from '../journal/journal.module';
import { PaymentCorrectionsController } from './payment-corrections.controller';
import { PaymentCorrectionsService } from './payment-corrections.service';

@Module({
  imports: [JournalModule, IdentityModule, CashModule],
  controllers: [PaymentCorrectionsController],
  providers: [PaymentCorrectionsService],
})
export class PaymentCorrectionsModule {}
