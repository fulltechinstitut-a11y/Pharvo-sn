import { Module } from '@nestjs/common';
import { IdentityModule } from '../identity/identity.module';
import { PlatformAuthService } from './platform-auth.service';
import {
  PlatformAdminController,
  PlatformAuthController,
  SignupController,
} from './platform.controllers';
import { PlatformGuard } from './platform.guard';
import { PlatformService } from './platform.service';

@Module({
  imports: [IdentityModule],
  controllers: [SignupController, PlatformAuthController, PlatformAdminController],
  providers: [PlatformAuthService, PlatformService, PlatformGuard],
  exports: [PlatformAuthService],
})
export class PlatformModule {}
