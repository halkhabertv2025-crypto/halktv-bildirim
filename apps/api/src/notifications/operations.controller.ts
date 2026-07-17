import { Body, Controller, Get, Param, Post, Req } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { CurrentActor, RequirePermissions, RequireStepUp } from '../auth/auth.decorators.js';
import { requestMetadata } from '../auth/auth.guards.js';
import type { PermissionContext } from '../auth/auth.types.js';
import { OperationsService } from './operations.service.js';

@Controller('operations')
@RequirePermissions('operations.manage')
export class OperationsController {
  public constructor(private readonly operations: OperationsService) {}
  @Get('queues') public queues() {
    return this.operations.queueHealth();
  }
  @Get('dead-letters') public deadLetters(@CurrentActor() actor: PermissionContext) {
    return this.operations.deadLetters(actor);
  }
  @Post('dead-letters/:id/requeue')
  @RequireStepUp('deadletter.requeue')
  public requeue(
    @Param('id') id: string,
    @Body('reason') reason: string | undefined,
    @CurrentActor() actor: PermissionContext,
    @Req() request: FastifyRequest,
  ) {
    return this.operations.requeue(id, reason, actor, requestMetadata(request));
  }
}
