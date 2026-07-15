import { Controller, Get, HttpCode, Param, Post, Query, Req } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { CurrentUser, RequirePermissions } from './auth.decorators.js';
import { requestMetadata } from './auth.guards.js';
import { SecurityEventService } from './security-event.service.js';
import type { UserPermissionContext } from './auth.types.js';

@Controller('security-events')
@RequirePermissions('audit.read')
export class SecurityEventController {
  public constructor(private readonly events: SecurityEventService) {}

  @Get()
  public async list(
    @CurrentUser() context: UserPermissionContext,
    @Query('limit') limit: string | undefined,
    @Req() request: FastifyRequest,
  ): Promise<Record<string, unknown>> {
    return { data: await this.events.list(context, limit), requestId: request.id };
  }

  @Post(':id/acknowledge')
  @HttpCode(200)
  public async acknowledge(
    @CurrentUser() context: UserPermissionContext,
    @Param('id') id: string,
    @Req() request: FastifyRequest,
  ): Promise<Record<string, unknown>> {
    await this.events.acknowledge(context, id, requestMetadata(request));
    return { requestId: request.id };
  }
}
