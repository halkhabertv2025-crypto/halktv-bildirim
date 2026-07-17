import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { CurrentActor, RequirePermissions, RequireStepUp } from '../auth/auth.decorators.js';
import { requestMetadata } from '../auth/auth.guards.js';
import type { PermissionContext } from '../auth/auth.types.js';
import { NotificationService } from './notification.service.js';

@Controller('notifications')
export class NotificationController {
  public constructor(private readonly notifications: NotificationService) {}
  private context(actor: PermissionContext, request: FastifyRequest) {
    return { actor, metadata: requestMetadata(request) };
  }

  @Post()
  @RequirePermissions('notifications.create')
  public create(
    @Body() body: unknown,
    @Headers('idempotency-key') key: string | undefined,
    @CurrentActor() actor: PermissionContext,
    @Req() request: FastifyRequest,
  ) {
    return this.notifications.create(body, key, this.context(actor, request));
  }

  @Get()
  @RequirePermissions('notifications.read')
  public list(
    @Query() query: Readonly<Record<string, unknown>>,
    @CurrentActor() actor: PermissionContext,
  ) {
    return this.notifications.list(query, actor);
  }

  @Get(':id')
  @RequirePermissions('notifications.read')
  public get(@Param('id') id: string, @CurrentActor() actor: PermissionContext) {
    return this.notifications.get(id, actor);
  }

  @Patch(':id')
  @RequirePermissions('notifications.create')
  public update(
    @Param('id') id: string,
    @Body() body: unknown,
    @Headers('if-match') ifMatch: string | undefined,
    @CurrentActor() actor: PermissionContext,
    @Req() request: FastifyRequest,
  ) {
    return this.notifications.update(id, body, ifMatch, this.context(actor, request));
  }

  @Post(':id/preview')
  @RequirePermissions('notifications.read')
  public preview(@Param('id') id: string, @CurrentActor() actor: PermissionContext) {
    return this.notifications.preview(id, actor);
  }

  @Post(':id/test-send')
  @HttpCode(202)
  @RequirePermissions('notifications.send')
  public testSend(
    @Param('id') id: string,
    @Body() body: unknown,
    @CurrentActor() actor: PermissionContext,
    @Req() request: FastifyRequest,
  ) {
    return this.notifications.testSend(id, body, this.context(actor, request));
  }

  @Post(':id/submit-approval')
  @RequirePermissions('notifications.create')
  public submit(
    @Param('id') id: string,
    @CurrentActor() actor: PermissionContext,
    @Req() request: FastifyRequest,
  ) {
    return this.notifications.submitApproval(id, this.context(actor, request));
  }

  @Post(':id/approve')
  @RequirePermissions('notifications.approve')
  public approve(
    @Param('id') id: string,
    @Body('comment') comment: string | undefined,
    @CurrentActor() actor: PermissionContext,
    @Req() request: FastifyRequest,
  ) {
    return this.notifications.decide(id, true, comment, this.context(actor, request));
  }

  @Post(':id/reject')
  @RequirePermissions('notifications.approve')
  public reject(
    @Param('id') id: string,
    @Body('comment') comment: string | undefined,
    @CurrentActor() actor: PermissionContext,
    @Req() request: FastifyRequest,
  ) {
    return this.notifications.decide(id, false, comment, this.context(actor, request));
  }

  @Post(':id/send')
  @HttpCode(202)
  @RequirePermissions('notifications.send')
  @RequireStepUp('notifications.send')
  public send(
    @Param('id') id: string,
    @Body() body: unknown,
    @Headers('idempotency-key') key: string | undefined,
    @CurrentActor() actor: PermissionContext,
    @Req() request: FastifyRequest,
  ) {
    return this.notifications.send(id, body, key, this.context(actor, request));
  }

  @Post(':id/schedule')
  @HttpCode(202)
  @RequirePermissions('notifications.send')
  @RequireStepUp('notifications.schedule')
  public schedule(
    @Param('id') id: string,
    @Body() body: unknown,
    @Headers('idempotency-key') key: string | undefined,
    @CurrentActor() actor: PermissionContext,
    @Req() request: FastifyRequest,
  ) {
    return this.notifications.schedule(id, body, key, this.context(actor, request));
  }

  @Post(':id/cancel')
  @RequirePermissions('notifications.cancel')
  public cancel(
    @Param('id') id: string,
    @Body('reason') reason: string | undefined,
    @CurrentActor() actor: PermissionContext,
    @Req() request: FastifyRequest,
  ) {
    return this.notifications.cancel(id, reason, this.context(actor, request));
  }

  @Post(':id/duplicate')
  @RequirePermissions('notifications.create')
  public duplicate(
    @Param('id') id: string,
    @CurrentActor() actor: PermissionContext,
    @Req() request: FastifyRequest,
  ) {
    return this.notifications.duplicate(id, this.context(actor, request));
  }

  @Get(':id/jobs')
  @RequirePermissions('notifications.read')
  public jobs(@Param('id') id: string, @CurrentActor() actor: PermissionContext) {
    return this.notifications.related(id, 'notification_jobs', actor);
  }
  @Get(':id/batches')
  @RequirePermissions('notifications.read')
  public batches(@Param('id') id: string, @CurrentActor() actor: PermissionContext) {
    return this.notifications.related(id, 'delivery_batches', actor);
  }
  @Get(':id/deliveries')
  @RequirePermissions('notifications.read')
  public deliveries(@Param('id') id: string, @CurrentActor() actor: PermissionContext) {
    return this.notifications.related(id, 'delivery_attempts', actor);
  }
  @Get(':id/approvals')
  @RequirePermissions('notifications.read')
  public approvals(@Param('id') id: string, @CurrentActor() actor: PermissionContext) {
    return this.notifications.related(id, 'notification_approvals', actor);
  }
  @Get(':id/audit')
  @RequirePermissions('audit.read')
  public audit(@Param('id') id: string, @CurrentActor() actor: PermissionContext) {
    return this.notifications.related(id, 'audit_logs', actor);
  }
}
