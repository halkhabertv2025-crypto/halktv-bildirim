import { Body, Controller, Get, Inject, Param, Patch, Post, Put, Query, Req } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import {
  CurrentActor,
  Public,
  RequireAnyPermission,
  RequirePermissions,
  RequireStepUp,
} from '../auth/auth.decorators.js';
import { requestMetadata } from '../auth/auth.guards.js';
import { APP_CONFIG, type AuthConfig, type PermissionContext } from '../auth/auth.types.js';
import { NotificationError } from '../notifications/notification.types.js';
import {
  devicePatchSchema,
  deviceRegistrationSchema,
  eventIngestionSchema,
  parseProviderInput,
  providerTestSchema,
  topicUpdateSchema,
} from './provider.types.js';
import { DeviceService, NotificationEventService, ProviderService } from './provider.service.js';

function sdkOrigin(request: FastifyRequest, config: AuthConfig, required = false): void {
  const origin = request.headers.origin;
  if (required && config.NODE_ENV === 'production' && typeof origin !== 'string') {
    throw new NotificationError('SDK_ORIGIN_DENIED', 403, 'SDK request origin is not allowed.');
  }
  if (
    typeof origin === 'string' &&
    config.WEB_PUSH_ALLOWED_ORIGINS.length > 0 &&
    !config.WEB_PUSH_ALLOWED_ORIGINS.includes(origin)
  ) {
    throw new NotificationError('SDK_ORIGIN_DENIED', 403, 'SDK request origin is not allowed.');
  }
}

@Controller('devices')
export class DeviceController {
  public constructor(
    private readonly devices: DeviceService,
    @Inject(APP_CONFIG) private readonly config: AuthConfig,
  ) {}

  @Public()
  @Post('register')
  public register(@Body() body: unknown, @Req() request: FastifyRequest) {
    const input = parseProviderInput(deviceRegistrationSchema, body);
    if (input.platform === 'web') sdkOrigin(request, this.config, true);
    if (
      input.platform !== 'web' &&
      this.config.MOBILE_ATTESTATION_MODE === 'enforce' &&
      typeof request.headers['x-mobile-attestation'] !== 'string'
    ) {
      throw new NotificationError(
        'MOBILE_ATTESTATION_REQUIRED',
        403,
        'Mobile attestation is required.',
      );
    }
    return this.devices.register(input, requestMetadata(request));
  }

  @Patch(':deviceId')
  @RequirePermissions('devices.manage')
  public patch(
    @Param('deviceId') deviceId: string,
    @Body() body: unknown,
    @CurrentActor() actor: PermissionContext,
  ) {
    return this.devices.patch(deviceId, parseProviderInput(devicePatchSchema, body), actor);
  }

  @Public()
  @Post(':deviceId/heartbeat')
  public heartbeat(@Param('deviceId') deviceId: string, @Req() request: FastifyRequest) {
    sdkOrigin(request, this.config);
    return this.devices.heartbeat(deviceId, requestMetadata(request));
  }

  @Public()
  @Post(':deviceId/unsubscribe')
  public unsubscribe(@Param('deviceId') deviceId: string, @Req() request: FastifyRequest) {
    sdkOrigin(request, this.config);
    return this.devices.unsubscribe(deviceId, requestMetadata(request));
  }

  @Get()
  @RequirePermissions('devices.read')
  public list(
    @CurrentActor() actor: PermissionContext,
    @Query() query: Readonly<Record<string, string | undefined>>,
  ) {
    return this.devices.list(actor, query);
  }

  @Get(':deviceId')
  @RequirePermissions('devices.read')
  public get(@Param('deviceId') deviceId: string, @CurrentActor() actor: PermissionContext) {
    return this.devices.get(deviceId, actor);
  }
}

@Controller('subscriptions')
export class SubscriptionController {
  public constructor(private readonly devices: DeviceService) {}

  @Get()
  @RequirePermissions('devices.read')
  public list(@CurrentActor() actor: PermissionContext) {
    return this.devices.listSubscriptions(actor);
  }

  @Get(':subscriptionId')
  @RequirePermissions('devices.read')
  public get(
    @Param('subscriptionId') subscriptionId: string,
    @CurrentActor() actor: PermissionContext,
  ) {
    return this.devices.getSubscription(subscriptionId, actor);
  }

  @Post(':subscriptionId/validate')
  @RequirePermissions('devices.manage')
  public validate(
    @Param('subscriptionId') subscriptionId: string,
    @CurrentActor() actor: PermissionContext,
  ) {
    return this.devices.validateSubscription(subscriptionId, actor);
  }

  @Post(':subscriptionId/deactivate')
  @RequirePermissions('devices.manage')
  public deactivate(
    @Param('subscriptionId') subscriptionId: string,
    @CurrentActor() actor: PermissionContext,
  ) {
    return this.devices.deactivateSubscription(subscriptionId, actor);
  }
}

@Controller('sdk')
export class SdkController {
  public constructor(
    private readonly devices: DeviceService,
    private readonly providers: ProviderService,
    private readonly events: NotificationEventService,
    @Inject(APP_CONFIG) private readonly config: AuthConfig,
  ) {}

  @Public()
  @Get('web-push/config')
  public webPushConfig() {
    return this.providers.webPushConfig();
  }

  @Public()
  @Get('migration-state')
  public migrationState(
    @Query('installationId') installationId: string | undefined,
    @Query('environment') environment: string | undefined,
    @Req() request: FastifyRequest,
  ) {
    sdkOrigin(request, this.config);
    if (!installationId || !['development', 'staging', 'production'].includes(environment ?? '')) {
      throw new NotificationError(
        'MIGRATION_STATE_INPUT_INVALID',
        400,
        'Installation and environment are required.',
      );
    }
    return this.devices.migrationState(
      installationId,
      environment as 'development' | 'staging' | 'production',
    );
  }

  @Public()
  @Put('devices/:installationId/topics')
  public topics(
    @Param('installationId') installationId: string,
    @Body() body: unknown,
    @Req() request: FastifyRequest,
  ) {
    sdkOrigin(request, this.config);
    const input = parseProviderInput(topicUpdateSchema, body);
    return this.devices.updateTopicsByInstallation(
      installationId,
      input.topicSlugs,
      requestMetadata(request),
    );
  }

  @Public()
  @Post('notification-events')
  public event(@Body() body: unknown, @Req() request: FastifyRequest) {
    sdkOrigin(request, this.config);
    return this.events.ingest(
      parseProviderInput(eventIngestionSchema, body),
      requestMetadata(request),
    );
  }
}

@Controller('providers')
@RequireAnyPermission('settings.manage', 'operations.manage')
export class ProviderController {
  public constructor(private readonly providers: ProviderService) {}

  @Get()
  public list(@CurrentActor() actor: PermissionContext) {
    return this.providers.list(actor);
  }

  @Get(':id')
  public get(@Param('id') id: string, @CurrentActor() actor: PermissionContext) {
    return this.providers.get(id, actor);
  }

  @Post(':id/test')
  @RequireStepUp('provider.test')
  public test(
    @Param('id') id: string,
    @Body() body: unknown,
    @CurrentActor() actor: PermissionContext,
    @Req() request: FastifyRequest,
  ) {
    const input = parseProviderInput(providerTestSchema, body);
    return this.providers.requestTest(id, input.subscriptionId, actor, requestMetadata(request));
  }
}

@Controller('operations')
export class ProviderOperationsController {
  public constructor(private readonly providers: ProviderService) {}

  @Get('providers')
  @RequirePermissions('operations.manage')
  public providersHealth(@CurrentActor() actor: PermissionContext) {
    return this.providers.operations(actor);
  }
}
