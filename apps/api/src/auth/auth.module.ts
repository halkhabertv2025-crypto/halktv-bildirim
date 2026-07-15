import { type DynamicModule, Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ApiKeyController, ApiKeyTestController } from './api-key.controller.js';
import { ApiKeyService } from './api-key.service.js';
import { AuditService } from './audit.service.js';
import { AuthController } from './auth.controller.js';
import {
  JwtAuthGuard,
  MfaGuard,
  OriginGuard,
  PermissionsGuard,
  StepUpGuard,
} from './auth.guards.js';
import { AuthService } from './auth.service.js';
import { APP_CONFIG, type AuthConfig } from './auth.types.js';
import { CidrRepository } from './cidr.repository.js';
import { DatabaseService } from './database.service.js';
import { MfaController } from './mfa.controller.js';
import { MfaPrimitiveService } from './mfa-primitive.service.js';
import { MfaService } from './mfa.service.js';
import { PasswordService } from './password.service.js';
import { PermissionService } from './permission.service.js';
import { RateLimitService } from './rate-limit.service.js';
import { SecretEncryptionService } from './secret-encryption.service.js';
import { SecurityEventController } from './security-event.controller.js';
import { SecurityEventService } from './security-event.service.js';
import { SessionService } from './session.service.js';
import { StepUpController, StepUpTestController } from './step-up.controller.js';
import { StepUpService } from './step-up.service.js';
import { TokenService } from './token.service.js';

@Module({})
// Nest modules are declarative metadata containers by design.
// eslint-disable-next-line @typescript-eslint/no-extraneous-class
export class AuthModule {
  public static register(config: AuthConfig): DynamicModule {
    return {
      module: AuthModule,
      global: true,
      controllers: [
        AuthController,
        MfaController,
        StepUpController,
        ApiKeyController,
        SecurityEventController,
        ...(config.NODE_ENV === 'test' ? [StepUpTestController, ApiKeyTestController] : []),
      ],
      providers: [
        { provide: APP_CONFIG, useValue: config },
        DatabaseService,
        AuditService,
        PasswordService,
        SecretEncryptionService,
        MfaPrimitiveService,
        MfaService,
        StepUpService,
        TokenService,
        PermissionService,
        RateLimitService,
        SessionService,
        CidrRepository,
        ApiKeyService,
        SecurityEventService,
        AuthService,
        OriginGuard,
        JwtAuthGuard,
        PermissionsGuard,
        MfaGuard,
        StepUpGuard,
        { provide: APP_GUARD, useExisting: OriginGuard },
        { provide: APP_GUARD, useExisting: JwtAuthGuard },
        { provide: APP_GUARD, useExisting: PermissionsGuard },
        { provide: APP_GUARD, useExisting: MfaGuard },
        { provide: APP_GUARD, useExisting: StepUpGuard },
      ],
      exports: [
        APP_CONFIG,
        DatabaseService,
        PasswordService,
        TokenService,
        AuthService,
        MfaService,
        StepUpService,
        ApiKeyService,
        PermissionService,
        AuditService,
        RateLimitService,
      ],
    };
  }
}
