import { Module } from '@nestjs/common';
import { IdentityModule } from '../identity/identity.module';
import { JournalModule } from '../journal/journal.module';
import { CustomersController } from './customers.controller';
import { CustomersService } from './customers.service';

@Module({
  imports: [JournalModule, IdentityModule],
  controllers: [CustomersController],
  providers: [CustomersService],
})
export class CustomersModule {}
