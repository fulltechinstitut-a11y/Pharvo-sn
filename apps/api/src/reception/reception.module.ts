import { Module } from '@nestjs/common';
import { IdentityModule } from '../identity/identity.module';
import { JournalModule } from '../journal/journal.module';
import {
  ReceptionsController,
  SupplierReturnsController,
  SuppliersController,
} from './reception.controllers';
import { ReceptionsService } from './receptions.service';
import { SupplierReturnsService } from './supplier-returns.service';
import { SuppliersService } from './suppliers.service';

@Module({
  imports: [JournalModule, IdentityModule],
  controllers: [SuppliersController, ReceptionsController, SupplierReturnsController],
  providers: [SuppliersService, ReceptionsService, SupplierReturnsService],
})
export class ReceptionModule {}
