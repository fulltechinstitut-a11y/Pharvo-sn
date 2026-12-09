import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { JournalModule } from '../journal/journal.module';
import { TenantsModule } from '../tenants/tenants.module';
import { AccessLogService } from './access-log.service';
import { AuthGuard } from './auth.guard';
import { AuthService } from './auth.service';
import { BootstrapService } from './bootstrap.service';
import { DevicesService } from './devices.service';
import {
  AccessLogController,
  AuthController,
  DevicesController,
  UsersController,
} from './identity.controllers';
import { UsersService } from './users.service';

@Module({
  imports: [JournalModule, TenantsModule],
  controllers: [AuthController, UsersController, DevicesController, AccessLogController],
  providers: [
    AccessLogService,
    AuthService,
    UsersService,
    DevicesService,
    BootstrapService,
    { provide: APP_GUARD, useClass: AuthGuard },
  ],
  exports: [AuthService, UsersService, DevicesService, BootstrapService, AccessLogService],
})
export class IdentityModule {}
