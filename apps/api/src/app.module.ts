import { Module } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { CatalogModule } from './catalog/catalog.module';
import { AppExceptionFilter } from './common/app-exception.filter';
import { DatabaseModule } from './database/database.module';
import { HealthController } from './health/health.controller';
import { IdentityModule } from './identity/identity.module';
import { JournalModule } from './journal/journal.module';
import { ReceptionModule } from './reception/reception.module';
import { MailModule } from './mail/mail.module';
import { PlatformModule } from './platform/platform.module';
import { SalesModule } from './sales/sales.module';
import { PricingModule } from './pricing/pricing.module';
import { PaymentCorrectionsModule } from './payment-corrections/payment-corrections.module';
import { ReversalsModule } from './reversals/reversals.module';
import { CashModule } from './cash/cash.module';
import { CustomersModule } from './customers/customers.module';
import { DashboardModule } from './dashboard/dashboard.module';
import { TenantsModule } from './tenants/tenants.module';

@Module({
  imports: [
    DatabaseModule,
    MailModule,
    TenantsModule,
    JournalModule,
    IdentityModule,
    CatalogModule,
    ReceptionModule,
    SalesModule,
    ReversalsModule,
    PricingModule,
    PaymentCorrectionsModule,
    CashModule,
    CustomersModule,
    DashboardModule,
    PlatformModule,
  ],
  controllers: [HealthController],
  providers: [{ provide: APP_FILTER, useClass: AppExceptionFilter }],
})
export class AppModule {}
