import { Module } from '@nestjs/common';
import { IdentityModule } from '../identity/identity.module';
import { JournalModule } from '../journal/journal.module';
import { CashController } from './cash.controller';
import { CashService } from './cash.service';

@Module({
  imports: [JournalModule, IdentityModule],
  controllers: [CashController],
  providers: [CashService],
})
export class CashModule {}
