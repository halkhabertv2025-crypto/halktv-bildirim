import { Body, Controller, Get, Headers, Param, Patch, Post, Query, Req } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { CurrentActor, RequireAnyPermission, RequirePermissions } from '../auth/auth.decorators.js';
import { requestMetadata } from '../auth/auth.guards.js';
import type { PermissionContext } from '../auth/auth.types.js';
import { NotificationError } from '../notifications/notification.types.js';
import { AdminService } from './admin.service.js';
import { parseAdminInput, segmentInputSchema, topicInputSchema } from './admin.types.js';

@Controller()
export class AdminController {
  public constructor(private readonly admin: AdminService) {}

  @Get('dashboard')
  @RequireAnyPermission('notifications.read', 'analytics.read', 'operations.manage')
  public dashboard(@CurrentActor() actor: PermissionContext) {
    return this.admin.dashboard(actor);
  }

  @Get('topics')
  @RequireAnyPermission('devices.read', 'segments.read')
  public topics(@CurrentActor() actor: PermissionContext) {
    return this.admin.topics(actor);
  }

  @Post('topics')
  @RequirePermissions('segments.manage')
  public createTopic(
    @Body() body: unknown,
    @CurrentActor() actor: PermissionContext,
    @Req() request: FastifyRequest,
  ) {
    return this.admin.createTopic(
      parseAdminInput(topicInputSchema, body),
      actor,
      requestMetadata(request),
    );
  }

  @Get('segments')
  @RequirePermissions('segments.read')
  public segments(@CurrentActor() actor: PermissionContext) {
    return this.admin.segments(actor);
  }

  @Get('segments/:id')
  @RequirePermissions('segments.read')
  public segment(@Param('id') id: string, @CurrentActor() actor: PermissionContext) {
    return this.admin.segment(id, actor);
  }

  @Post('segments')
  @RequirePermissions('segments.manage')
  public createSegment(
    @Body() body: unknown,
    @CurrentActor() actor: PermissionContext,
    @Req() request: FastifyRequest,
  ) {
    return this.admin.createSegment(
      parseAdminInput(segmentInputSchema, body),
      actor,
      requestMetadata(request),
    );
  }

  @Patch('segments/:id')
  @RequirePermissions('segments.manage')
  public updateSegment(
    @Param('id') id: string,
    @Body() body: unknown,
    @Headers('if-match') ifMatch: string | undefined,
    @CurrentActor() actor: PermissionContext,
    @Req() request: FastifyRequest,
  ) {
    const match = /^"version-(\d+)"$/u.exec(ifMatch ?? '');
    if (!match)
      throw new NotificationError('IF_MATCH_REQUIRED', 400, 'If-Match version is required.');
    return this.admin.updateSegment(
      id,
      parseAdminInput(segmentInputSchema, body),
      Number(match[1]),
      actor,
      requestMetadata(request),
    );
  }

  @Get('audit-logs')
  @RequirePermissions('audit.read')
  public auditLogs(
    @Query('resourceId') resourceId: string | undefined,
    @CurrentActor() actor: PermissionContext,
  ) {
    return this.admin.auditLogs(actor, resourceId);
  }

  @Get('migration/overview')
  @RequireAnyPermission('analytics.read', 'operations.manage')
  public migrationOverview(@CurrentActor() actor: PermissionContext) {
    return this.admin.migrationOverview(actor);
  }
}
