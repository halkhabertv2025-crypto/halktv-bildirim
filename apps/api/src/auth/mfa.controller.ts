import { Body, Controller, Get, HttpCode, Post, Req } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { CurrentUser } from './auth.decorators.js';
import { requestMetadata } from './auth.guards.js';
import { MfaService } from './mfa.service.js';
import type { UserPermissionContext } from './auth.types.js';

@Controller('auth/mfa')
export class MfaController {
  public constructor(private readonly mfa: MfaService) {}

  @Post('totp/setup')
  @HttpCode(200)
  public setup(
    @CurrentUser() context: UserPermissionContext,
    @Body() body: unknown,
    @Req() request: FastifyRequest,
  ): Promise<Record<string, unknown>> {
    return this.mfa.setup(context, body, requestMetadata(request));
  }

  @Post('totp/verify')
  @HttpCode(200)
  public async verify(
    @CurrentUser() context: UserPermissionContext,
    @Body() body: unknown,
    @Req() request: FastifyRequest,
  ): Promise<Record<string, unknown>> {
    return { ...(await this.mfa.verifySetup(context, body, requestMetadata(request))) };
  }

  @Post('totp/disable')
  @HttpCode(200)
  public async disable(
    @CurrentUser() context: UserPermissionContext,
    @Body() body: unknown,
    @Req() request: FastifyRequest,
  ): Promise<Record<string, unknown>> {
    await this.mfa.disable(context, body, requestMetadata(request));
    return { requestId: request.id };
  }

  @Post('recovery-codes/regenerate')
  @HttpCode(200)
  public async regenerate(
    @CurrentUser() context: UserPermissionContext,
    @Body() body: unknown,
    @Req() request: FastifyRequest,
  ): Promise<Record<string, unknown>> {
    return {
      recoveryCodes: await this.mfa.regenerateRecoveryCodes(
        context,
        body,
        requestMetadata(request),
      ),
      requestId: request.id,
    };
  }

  @Post('recovery-code/verify')
  @HttpCode(200)
  public async verifyRecovery(
    @CurrentUser() context: UserPermissionContext,
    @Body() body: unknown,
    @Req() request: FastifyRequest,
  ): Promise<Record<string, unknown>> {
    return { ...(await this.mfa.verifyRecoveryCode(context, body, requestMetadata(request))) };
  }

  @Get('status')
  public async status(
    @CurrentUser() context: UserPermissionContext,
    @Req() request: FastifyRequest,
  ): Promise<Record<string, unknown>> {
    return { ...(await this.mfa.status(context)), requestId: request.id };
  }
}
