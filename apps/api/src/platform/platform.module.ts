import { Module } from '@nestjs/common';
import { IdentityModule } from '../identity/identity.module';
import { ActivationService } from './activation.service';
import { ContactsService } from './contacts.service';
import { PlatformAuthService } from './platform-auth.service';
import {
  ActivationController,
  PlatformAdminController,
  PlatformAuthController,
  PublicContactsController,
  SignupController,
} from './platform.controllers';
import { PlatformGuard } from './platform.guard';
import { PlatformService } from './platform.service';

@Module({
  imports: [IdentityModule],
  controllers: [
    SignupController,
    ActivationController,
    PublicContactsController,
    PlatformAuthController,
    PlatformAdminController,
  ],
  providers: [
    PlatformAuthService,
    PlatformService,
    ActivationService,
    ContactsService,
    PlatformGuard,
  ],
  exports: [PlatformAuthService],
})
export class PlatformModule {}
