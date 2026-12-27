import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import {
  GovernanceController,
  GroupsController,
  MembershipsController,
  MyPermissionsController,
  RoleAssignmentsController,
  RolesController,
} from '../access/access.controllers';
import { GroupsService } from '../access/groups.service';
import { PermissionsService } from '../access/permissions.service';
import { RolesService } from '../access/roles.service';
import { JournalModule } from '../journal/journal.module';
import { TenantsModule } from '../tenants/tenants.module';
import { AccessLogService } from './access-log.service';
import { AccountService } from './account.service';
import { AuthGuard } from './auth.guard';
import { AuthService } from './auth.service';
import { BootstrapService } from './bootstrap.service';
import { DevicesService } from './devices.service';
import {
  AccessLogController,
  AuthController,
  DevicesController,
  PasswordResetController,
  UsersController,
} from './identity.controllers';
import { TokensService } from './tokens.service';
import { ThrottleService } from './throttle.service';
import { UsersService } from './users.service';

@Module({
  imports: [JournalModule, TenantsModule],
  controllers: [
    AuthController,
    PasswordResetController,
    MyPermissionsController,
    UsersController,
    DevicesController,
    AccessLogController,
    GroupsController,
    MembershipsController,
    RolesController,
    RoleAssignmentsController,
    GovernanceController,
  ],
  providers: [
    AccessLogService,
    AuthService,
    ThrottleService,
    TokensService,
    AccountService,
    UsersService,
    DevicesService,
    BootstrapService,
    PermissionsService,
    GroupsService,
    RolesService,
    { provide: APP_GUARD, useClass: AuthGuard },
  ],
  exports: [
    AuthService,
    TokensService,
    UsersService,
    DevicesService,
    BootstrapService,
    AccessLogService,
    PermissionsService,
    GroupsService,
    RolesService,
  ],
})
export class IdentityModule {}
