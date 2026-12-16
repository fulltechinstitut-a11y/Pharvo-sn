import { Module } from '@nestjs/common';
import { IdentityModule } from '../identity/identity.module';
import { ContactsService } from './contacts.service';
import { PlatformAuthService } from './platform-auth.service';
import {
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
    PublicContactsController,
    PlatformAuthController,
    PlatformAdminController,
  ],
  providers: [PlatformAuthService, PlatformService, ContactsService, PlatformGuard],
  exports: [PlatformAuthService],
})
export class PlatformModule {}
