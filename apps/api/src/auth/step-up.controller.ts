import { Body, Controller, HttpCode, Post, Req } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { CurrentUser, RequireStepUp } from './auth.decorators.js';
import { requestMetadata } from './auth.guards.js';
import { StepUpService } from './step-up.service.js';
import type { UserPermissionContext } from './auth.types.js';

@Controller('auth/step-up')
export class StepUpController {
  public constructor(private readonly stepUp: StepUpService) {}

  @Post('password')
  @HttpCode(200)
  public password(
    @CurrentUser() context: UserPermissionContext,
    @Body() body: unknown,
    @Req() request: FastifyRequest,
  ): Promise<Record<string, unknown>> {
    return this.stepUp.withPassword(context, body, requestMetadata(request));
  }

  @Post('mfa')
  @HttpCode(200)
  public mfa(
    @CurrentUser() context: UserPermissionContext,
    @Body() body: unknown,
    @Req() request: FastifyRequest,
  ): Promise<Record<string, unknown>> {
    return this.stepUp.withMfa(context, body, requestMetadata(request));
  }
}

@Controller('step-up-test')
export class StepUpTestController {
  @Post(':id')
  @HttpCode(200)
  @RequireStepUp('test.protected')
  public protectedRoute(
    @CurrentUser() context: UserPermissionContext,
    @Req() request: FastifyRequest,
  ): Record<string, unknown> {
    return { authorized: true, userId: context.userId, requestId: request.id };
  }
}
