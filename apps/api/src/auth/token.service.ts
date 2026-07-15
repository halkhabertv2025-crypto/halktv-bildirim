import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { Inject, Injectable } from '@nestjs/common';
import { errors as joseErrors, importPKCS8, importSPKI, jwtVerify, SignJWT } from 'jose';
import {
  APP_CONFIG,
  AuthError,
  type AccessTokenClaims,
  type AuthConfig,
  type StepUpClaims,
} from './auth.types.js';

interface AccessTokenInput extends Omit<AccessTokenClaims, 'jti' | 'amr' | 'mfa' | 'auth_time'> {
  readonly amr?: readonly string[];
  readonly mfa?: boolean;
  readonly authTime?: number;
}

export interface StepUpTokenInput {
  readonly userId: string;
  readonly organizationId: string;
  readonly sessionId: string;
  readonly action: string;
  readonly resourceId?: string;
  readonly recipientCount?: number;
  readonly notificationVersion?: number;
  readonly oneTime: boolean;
  readonly authTime: number;
}

@Injectable()
export class TokenService {
  private privateKeyPromise: Promise<CryptoKey> | undefined;
  private publicKeyPromise: Promise<CryptoKey> | undefined;

  public constructor(@Inject(APP_CONFIG) private readonly config: AuthConfig) {}

  public async sign(claims: AccessTokenInput): Promise<string> {
    const authTime = claims.authTime ?? Math.floor(Date.now() / 1000);
    const amr = claims.amr ?? ['pwd'];
    return new SignJWT({
      org: claims.org,
      sid: claims.sid,
      roles: [...claims.roles],
      permissionsVersion: claims.permissionsVersion,
      amr: [...amr],
      mfa: claims.mfa ?? false,
      auth_time: authTime,
    })
      .setProtectedHeader({ alg: 'RS256', kid: this.config.JWT_KEY_ID, typ: 'JWT' })
      .setIssuer(this.config.JWT_ISSUER)
      .setAudience(this.config.JWT_AUDIENCE)
      .setSubject(claims.sub)
      .setJti(randomUUID())
      .setIssuedAt()
      .setExpirationTime(`${String(this.config.ACCESS_TOKEN_TTL_SECONDS)}s`)
      .sign(await this.privateKey());
  }

  public async verify(token: string): Promise<AccessTokenClaims> {
    try {
      const result = await jwtVerify(token, await this.publicKey(), {
        algorithms: ['RS256'],
        issuer: this.config.JWT_ISSUER,
        audience: this.config.JWT_AUDIENCE,
      });
      if (result.protectedHeader.kid !== this.config.JWT_KEY_ID) {
        throw new AuthError('AUTH_TOKEN_INVALID', 401, 'Access token is invalid.');
      }
      const { payload } = result;
      if (
        typeof payload.sub !== 'string' ||
        typeof payload.org !== 'string' ||
        typeof payload.sid !== 'string' ||
        typeof payload.jti !== 'string' ||
        typeof payload.permissionsVersion !== 'number' ||
        typeof payload.mfa !== 'boolean' ||
        typeof payload.auth_time !== 'number' ||
        !Array.isArray(payload.amr) ||
        !payload.amr.every((method) => typeof method === 'string') ||
        !Array.isArray(payload.roles) ||
        !payload.roles.every((role) => typeof role === 'string')
      ) {
        throw new AuthError('AUTH_TOKEN_INVALID', 401, 'Access token is invalid.');
      }
      return {
        sub: payload.sub,
        org: payload.org,
        sid: payload.sid,
        roles: payload.roles,
        permissionsVersion: payload.permissionsVersion,
        amr: payload.amr,
        mfa: payload.mfa,
        auth_time: payload.auth_time,
        jti: payload.jti,
      };
    } catch (error: unknown) {
      if (error instanceof AuthError) {
        throw error;
      }
      if (error instanceof joseErrors.JWTExpired) {
        throw new AuthError('AUTH_TOKEN_EXPIRED', 401, 'Access token has expired.');
      }
      throw new AuthError('AUTH_TOKEN_INVALID', 401, 'Access token is invalid.');
    }
  }

  public generateRefreshToken(): string {
    return randomBytes(32).toString('base64url');
  }

  public hashRefreshToken(token: string): string {
    return createHmac('sha256', this.config.REFRESH_TOKEN_HMAC_SECRET).update(token).digest('hex');
  }

  public async signStepUp(input: StepUpTokenInput): Promise<string> {
    const payload: Record<string, string | number | boolean> = {
      scope: 'step_up',
      action: input.action,
      oneTime: input.oneTime,
      auth_time: input.authTime,
      org: input.organizationId,
      sid: input.sessionId,
    };
    if (input.resourceId) payload.resourceId = input.resourceId;
    if (input.recipientCount !== undefined) payload.recipientCount = input.recipientCount;
    if (input.notificationVersion !== undefined) {
      payload.notificationVersion = input.notificationVersion;
    }
    return new SignJWT(payload)
      .setProtectedHeader({ alg: 'RS256', kid: this.config.JWT_KEY_ID, typ: 'step-up+jwt' })
      .setIssuer(this.config.JWT_ISSUER)
      .setAudience(this.config.JWT_AUDIENCE)
      .setSubject(input.userId)
      .setJti(randomUUID())
      .setIssuedAt()
      .setExpirationTime(`${String(this.config.STEP_UP_TTL_SECONDS)}s`)
      .sign(await this.privateKey());
  }

  public async verifyStepUp(token: string): Promise<StepUpClaims> {
    try {
      const result = await jwtVerify(token, await this.publicKey(), {
        algorithms: ['RS256'],
        issuer: this.config.JWT_ISSUER,
        audience: this.config.JWT_AUDIENCE,
      });
      const { payload, protectedHeader } = result;
      if (
        protectedHeader.kid !== this.config.JWT_KEY_ID ||
        protectedHeader.typ !== 'step-up+jwt' ||
        payload.scope !== 'step_up' ||
        typeof payload.sub !== 'string' ||
        typeof payload.org !== 'string' ||
        typeof payload.sid !== 'string' ||
        typeof payload.action !== 'string' ||
        typeof payload.oneTime !== 'boolean' ||
        typeof payload.auth_time !== 'number' ||
        typeof payload.jti !== 'string' ||
        typeof payload.iat !== 'number' ||
        typeof payload.exp !== 'number'
      ) {
        throw new AuthError('AUTH_STEP_UP_INVALID', 401, 'Step-up token is invalid.');
      }
      return {
        sub: payload.sub,
        org: payload.org,
        sid: payload.sid,
        action: payload.action,
        ...(typeof payload.resourceId === 'string' ? { resourceId: payload.resourceId } : {}),
        ...(typeof payload.recipientCount === 'number'
          ? { recipientCount: payload.recipientCount }
          : {}),
        ...(typeof payload.notificationVersion === 'number'
          ? { notificationVersion: payload.notificationVersion }
          : {}),
        oneTime: payload.oneTime,
        auth_time: payload.auth_time,
        jti: payload.jti,
        iat: payload.iat,
        exp: payload.exp,
      };
    } catch (error: unknown) {
      if (error instanceof AuthError) throw error;
      throw new AuthError('AUTH_STEP_UP_INVALID', 401, 'Step-up token is invalid.');
    }
  }

  private privateKey(): Promise<CryptoKey> {
    this.privateKeyPromise ??= this.readKey(
      this.config.JWT_PRIVATE_KEY,
      this.config.JWT_PRIVATE_KEY_PATH,
    ).then((key) => importPKCS8(key, 'RS256'));
    return this.privateKeyPromise;
  }

  private publicKey(): Promise<CryptoKey> {
    this.publicKeyPromise ??= this.readKey(
      this.config.JWT_PUBLIC_KEY,
      this.config.JWT_PUBLIC_KEY_PATH,
    ).then((key) => importSPKI(key, 'RS256'));
    return this.publicKeyPromise;
  }

  private async readKey(value: string | undefined, path: string | undefined): Promise<string> {
    if (value) {
      return value.replaceAll('\\n', '\n');
    }
    if (path) {
      return readFile(path, 'utf8');
    }
    throw new Error('JWT key configuration is missing.');
  }
}
