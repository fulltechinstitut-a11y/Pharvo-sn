import { Module } from '@nestjs/common';
import { CashModule } from '../cash/cash.module';
import { IdentityModule } from '../identity/identity.module';
import { SalesModule } from '../sales/sales.module';
import { DashboardController, InvestigationController } from './dashboard.controller';
import { DashboardService } from './dashboard.service';
import { InvestigationService } from './investigation.service';

@Module({
  imports: [IdentityModule, CashModule, SalesModule],
  controllers: [DashboardController, InvestigationController],
  providers: [DashboardService, InvestigationService],
})
export class DashboardModule {}
