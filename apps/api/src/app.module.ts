import { Module } from '@nestjs/common';
import { DatabaseModule } from './database/database.module';
import { HealthController } from './health/health.controller';
import { JournalModule } from './journal/journal.module';
import { TenantsModule } from './tenants/tenants.module';

@Module({
  imports: [DatabaseModule, TenantsModule, JournalModule],
  controllers: [HealthController],
})
export class AppModule {}
