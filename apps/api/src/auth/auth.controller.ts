import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Param,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { AuthService, type AuthTokensResponse } from './auth.service.js';
import { CurrentUser, Public, RequirePermissions } from './auth.decorators.js';
import { requestMetadata } from './auth.guards.js';
import {
  APP_CONFIG,
  type AuthConfig,
  type PermissionContext,
  type UserPermissionContext,
} from './auth.types.js';

const refreshCookieName = 'pulse_refresh';

@Controller('auth')
export class AuthController {
  public constructor(
    @Inject(APP_CONFIG) private readonly config: AuthConfig,
    private readonly auth: AuthService,
  ) {}

  @Public()
  @Post('login')
  @HttpCode(200)
  public async login(
    @Body() body: unknown,
    @Req() request: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<Record<string, unknown>> {
    const result = await this.auth.login(body, requestMetadata(request));
    this.setRefreshCookie(reply, result);
    return this.publicTokenResponse(result, request.id);
  }

  @Public()
  @Post('refresh')
  @HttpCode(200)
  public async refresh(
    @Req() request: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<Record<string, unknown>> {
    const result = await this.auth.refresh(
      request.cookies[refreshCookieName],
      requestMetadata(request),
    );
    this.setRefreshCookie(reply, result);
    return this.publicTokenResponse(result, request.id);
  }

  @Post('logout')
  @HttpCode(200)
  public async logout(
    @CurrentUser() context: UserPermissionContext,
    @Req() request: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<Record<string, unknown>> {
    await this.auth.logout(context, requestMetadata(request));
    this.clearRefreshCookie(reply);
    return { requestId: request.id };
  }

  @Post('logout-all')
  @HttpCode(200)
  public async logoutAll(
    @CurrentUser() context: UserPermissionContext,
    @Req() request: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<Record<string, unknown>> {
    await this.auth.logoutAll(context, requestMetadata(request));
    this.clearRefreshCookie(reply);
    return { requestId: request.id };
  }

  @Get('me')
  public async me(
    @CurrentUser() context: UserPermissionContext,
    @Req() request: FastifyRequest,
  ): Promise<Record<string, unknown>> {
    return { ...(await this.auth.me(context)), requestId: request.id };
  }

  @Get('sessions')
  public async sessions(
    @CurrentUser() context: UserPermissionContext,
    @Req() request: FastifyRequest,
  ): Promise<Record<string, unknown>> {
    return { data: await this.auth.listSessions(context), requestId: request.id };
  }

  @Delete('sessions/:sessionId')
  public async revokeSession(
    @CurrentUser() context: UserPermissionContext,
    @Param('sessionId') sessionId: string,
    @Req() request: FastifyRequest,
  ): Promise<Record<string, unknown>> {
    await this.auth.revokeSession(context, sessionId, requestMetadata(request));
    return { requestId: request.id };
  }

  @Post('password/change')
  @HttpCode(200)
  public async changePassword(
    @CurrentUser() context: UserPermissionContext,
    @Body() body: unknown,
    @Req() request: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<Record<string, unknown>> {
    const result = await this.auth.changePassword(context, body, requestMetadata(request));
    this.setRefreshCookie(reply, result);
    return this.publicTokenResponse(result, request.id);
  }

  @Get('permission-probe')
  @RequirePermissions('audit.read')
  public permissionProbe(
    @CurrentUser() context: PermissionContext,
    @Req() request: FastifyRequest,
  ): Record<string, unknown> {
    this.auth.requirePermission(context, 'audit.read');
    return { authorized: true, requestId: request.id };
  }

  private setRefreshCookie(reply: FastifyReply, result: AuthTokensResponse): void {
    reply.setCookie(refreshCookieName, result.refreshToken, {
      httpOnly: true,
      secure: this.config.AUTH_SECURE_COOKIE,
      sameSite: 'strict',
      path: '/api/v1/auth',
      expires: result.refreshExpiresAt,
    });
  }

  private clearRefreshCookie(reply: FastifyReply): void {
    reply.clearCookie(refreshCookieName, {
      httpOnly: true,
      secure: this.config.AUTH_SECURE_COOKIE,
      sameSite: 'strict',
      path: '/api/v1/auth',
    });
  }

  private publicTokenResponse(
    result: AuthTokensResponse,
    requestId: string,
  ): Record<string, unknown> {
    return {
      accessToken: result.accessToken,
      expiresIn: result.expiresIn,
      user: result.user,
      mfa: result.mfa,
      requestId,
    };
  }
}
