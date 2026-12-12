import { Module } from '@nestjs/common';
import { CashModule } from '../cash/cash.module';
import { IdentityModule } from '../identity/identity.module';
import { JournalModule } from '../journal/journal.module';
import { SalesModule } from '../sales/sales.module';
import {
  DashboardController,
  ExportsController,
  InvestigationController,
} from './dashboard.controller';
import { ExportService } from './export.service';
import { DashboardService } from './dashboard.service';
import { InvestigationService } from './investigation.service';

@Module({
  imports: [IdentityModule, JournalModule, CashModule, SalesModule],
  controllers: [DashboardController, InvestigationController, ExportsController],
  providers: [DashboardService, InvestigationService, ExportService],
})
export class DashboardModule {}
