import { Module } from '@nestjs/common';
import { CashModule } from '../cash/cash.module';
import { IdentityModule } from '../identity/identity.module';
import { SalesModule } from '../sales/sales.module';
import { DashboardController } from './dashboard.controller';
import { DashboardService } from './dashboard.service';

@Module({
  imports: [IdentityModule, CashModule, SalesModule],
  controllers: [DashboardController],
  providers: [DashboardService],
})
export class DashboardModule {}
