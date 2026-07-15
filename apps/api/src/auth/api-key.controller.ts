import { Body, Controller, Delete, Get, HttpCode, Param, Post, Req } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { ApiKeyService } from './api-key.service.js';
import { CurrentActor, CurrentUser, RequirePermissions, RequireStepUp } from './auth.decorators.js';
import { requestMetadata } from './auth.guards.js';
import type { PermissionContext, UserPermissionContext } from './auth.types.js';

@Controller('api-keys')
@RequirePermissions('api_keys.manage')
export class ApiKeyController {
  public constructor(private readonly apiKeys: ApiKeyService) {}

  @Get()
  public async list(
    @CurrentUser() context: UserPermissionContext,
    @Req() request: FastifyRequest,
  ): Promise<Record<string, unknown>> {
    return { data: await this.apiKeys.list(context), requestId: request.id };
  }

  @Post()
  @RequireStepUp('api_keys.create')
  public create(
    @CurrentUser() context: UserPermissionContext,
    @Body() body: unknown,
    @Req() request: FastifyRequest,
  ): Promise<Record<string, unknown>> {
    return this.apiKeys.create(context, body, requestMetadata(request));
  }

  @Get(':id')
  public get(
    @CurrentUser() context: UserPermissionContext,
    @Param('id') id: string,
  ): Promise<Record<string, unknown>> {
    return this.apiKeys.get(context, id);
  }

  @Post(':id/rotate')
  @HttpCode(200)
  @RequireStepUp('api_keys.rotate')
  public rotate(
    @CurrentUser() context: UserPermissionContext,
    @Param('id') id: string,
    @Req() request: FastifyRequest,
  ): Promise<Record<string, unknown>> {
    return this.apiKeys.rotate(context, id, requestMetadata(request));
  }

  @Post(':id/revoke')
  @HttpCode(200)
  public async revoke(
    @CurrentUser() context: UserPermissionContext,
    @Param('id') id: string,
    @Req() request: FastifyRequest,
  ): Promise<Record<string, unknown>> {
    await this.apiKeys.revoke(context, id, requestMetadata(request));
    return { requestId: request.id };
  }

  @Delete(':id')
  public async remove(
    @CurrentUser() context: UserPermissionContext,
    @Param('id') id: string,
    @Req() request: FastifyRequest,
  ): Promise<Record<string, unknown>> {
    await this.apiKeys.remove(context, id, requestMetadata(request));
    return { requestId: request.id };
  }
}

@Controller('api-key-test')
export class ApiKeyTestController {
  @Get('scope-probe')
  @RequirePermissions('notifications.read')
  public probe(
    @CurrentActor() context: PermissionContext,
    @Req() request: FastifyRequest,
  ): Record<string, unknown> {
    return {
      authorized: true,
      actorType: context.actorType,
      organizationId: context.organizationId,
      requestId: request.id,
    };
  }

  @Get('send-probe')
  @RequirePermissions('notifications.send')
  public sendProbe(
    @CurrentActor() context: PermissionContext,
    @Req() request: FastifyRequest,
  ): Record<string, unknown> {
    return { authorized: true, actorType: context.actorType, requestId: request.id };
  }
}
