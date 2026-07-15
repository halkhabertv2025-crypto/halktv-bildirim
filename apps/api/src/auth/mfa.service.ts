import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';
import { AuditService } from './audit.service.js';
import { DatabaseService } from './database.service.js';
import { MfaPrimitiveService } from './mfa-primitive.service.js';
import { PasswordService } from './password.service.js';
import { PermissionService } from './permission.service.js';
import { RateLimitService } from './rate-limit.service.js';
import { SecretEncryptionService } from './secret-encryption.service.js';
import { TokenService } from './token.service.js';
import {
  APP_CONFIG,
  AuthError,
  type AuthConfig,
  type RequestMetadata,
  type UserPermissionContext,
} from './auth.types.js';

const passwordSchema = z.object({ password: z.string().min(1).max(128) });
const codeSchema = z.object({ code: z.string().min(1).max(64) });

interface TotpRow {
  readonly id: string;
  readonly secret_ciphertext: Buffer;
  readonly verified_at: Date | null;
}

export interface MfaVerificationResult {
  readonly accessToken: string;
  readonly expiresIn: number;
  readonly recoveryCodes?: readonly string[];
}

@Injectable()
export class MfaService {
  public constructor(
    @Inject(APP_CONFIG) private readonly config: AuthConfig,
    private readonly database: DatabaseService,
    private readonly passwords: PasswordService,
    private readonly encryption: SecretEncryptionService,
    private readonly primitive: MfaPrimitiveService,
    private readonly rateLimits: RateLimitService,
    private readonly permissions: PermissionService,
    private readonly tokens: TokenService,
    private readonly audit: AuditService,
  ) {}

  public async status(context: UserPermissionContext): Promise<Record<string, unknown>> {
    const methods = await this.database.query<{
      id: string;
      verified_at: Date | null;
      last_used_at: Date | null;
      created_at: Date;
    }>(
      `SELECT id, verified_at, last_used_at, created_at
         FROM user_mfa_methods
        WHERE user_id = $1 AND method_type = 'totp' AND revoked_at IS NULL`,
      [context.userId],
    );
    const recovery = await this.database.query<{ available: string }>(
      `SELECT count(*)::text AS available
         FROM mfa_recovery_codes
        WHERE user_id = $1 AND used_at IS NULL`,
      [context.userId],
    );
    const method = methods.rows[0];
    return {
      enrolled: Boolean(method?.verified_at),
      pendingSetup: Boolean(method && !method.verified_at),
      sessionMfaAuthenticated: Boolean(context.mfaAuthenticatedAt),
      method: method
        ? {
            id: method.id,
            type: 'totp',
            verifiedAt: method.verified_at,
            lastUsedAt: method.last_used_at,
            createdAt: method.created_at,
          }
        : null,
      recoveryCodesAvailable: Number(recovery.rows[0]?.available ?? 0),
    };
  }

  public async setup(
    context: UserPermissionContext,
    input: unknown,
    metadata: RequestMetadata,
  ): Promise<{ readonly methodId: string; readonly secret: string; readonly uri: string }> {
    const parsed = passwordSchema.safeParse(input);
    if (!parsed.success) throw new AuthError('AUTH_PASSWORD_INVALID', 422, 'Password is invalid.');
    await this.verifyPassword(context, parsed.data.password);
    const existing = await this.database.query(
      `SELECT 1 FROM user_mfa_methods
        WHERE user_id = $1 AND method_type = 'totp' AND verified_at IS NOT NULL
          AND revoked_at IS NULL`,
      [context.userId],
    );
    if (existing.rowCount) {
      throw new AuthError('AUTH_MFA_INVALID', 409, 'TOTP MFA is already enrolled.');
    }
    const setup = this.primitive.createTotp(context.userId);
    const ciphertext = await this.encryption.encrypt(setup.secret);
    const result = await this.database.transaction(async (client) => {
      await client.query(
        `UPDATE user_mfa_methods SET revoked_at = now()
          WHERE user_id = $1 AND method_type = 'totp' AND verified_at IS NULL
            AND revoked_at IS NULL`,
        [context.userId],
      );
      return client.query<{ id: string }>(
        `INSERT INTO user_mfa_methods
          (user_id, method_type, label, secret_ciphertext, is_primary)
         VALUES ($1, 'totp', 'Authenticator app', $2, true)
         RETURNING id`,
        [context.userId, ciphertext],
      );
    });
    const methodId = result.rows[0]?.id;
    if (!methodId) throw new Error('TOTP setup could not be created.');
    await this.record('mfa_setup', 'auth.mfa_setup', context, methodId, metadata);
    return { methodId, secret: setup.secret, uri: setup.uri };
  }

  public async verifySetup(
    context: UserPermissionContext,
    input: unknown,
    metadata: RequestMetadata,
  ): Promise<MfaVerificationResult> {
    const parsed = codeSchema.safeParse(input);
    if (!parsed.success) throw new AuthError('AUTH_MFA_INVALID', 401, 'MFA code is invalid.');
    const method = await this.activeTotp(context.userId, false);
    if (!method) throw new AuthError('AUTH_MFA_NOT_ENROLLED', 409, 'TOTP setup is not pending.');
    await this.consumeAndValidateTotp(context.userId, method, parsed.data.code, metadata);
    const recoveryCodes = this.primitive.generateRecoveryCodes();
    await this.database.transaction(async (client) => {
      await client.query(
        `UPDATE user_mfa_methods
            SET verified_at = now(), last_used_at = now()
          WHERE id = $1 AND verified_at IS NULL AND revoked_at IS NULL`,
        [method.id],
      );
      await client.query('DELETE FROM mfa_recovery_codes WHERE user_id = $1', [context.userId]);
      for (const code of recoveryCodes) {
        await client.query('INSERT INTO mfa_recovery_codes (user_id, code_hash) VALUES ($1, $2)', [
          context.userId,
          this.primitive.hashRecoveryCode(code),
        ]);
      }
      await client.query('UPDATE sessions SET mfa_authenticated_at = now() WHERE id = $1', [
        context.sessionId,
      ]);
    });
    await Promise.all([
      this.record('mfa_enabled', 'auth.mfa_enabled', context, method.id, metadata),
      this.record(
        'recovery_codes_generated',
        'auth.recovery_codes_generated',
        context,
        context.userId,
        metadata,
      ),
    ]);
    return { ...(await this.issueAssuredAccessToken(context, ['pwd', 'otp'])), recoveryCodes };
  }

  public async disable(
    context: UserPermissionContext,
    input: unknown,
    metadata: RequestMetadata,
  ): Promise<void> {
    const parsed = passwordSchema.safeParse(input);
    if (!parsed.success) throw new AuthError('AUTH_PASSWORD_INVALID', 422, 'Password is invalid.');
    if (!context.mfaAuthenticatedAt) {
      throw new AuthError('AUTH_MFA_REQUIRED', 403, 'MFA authentication is required.');
    }
    await this.verifyPassword(context, parsed.data.password);
    await this.database.transaction(async (client) => {
      await client.query(
        `UPDATE user_mfa_methods SET revoked_at = now()
          WHERE user_id = $1 AND revoked_at IS NULL`,
        [context.userId],
      );
      await client.query('DELETE FROM mfa_recovery_codes WHERE user_id = $1', [context.userId]);
      await client.query(
        'UPDATE sessions SET mfa_authenticated_at = NULL WHERE user_id = $1 AND revoked_at IS NULL',
        [context.userId],
      );
    });
    await this.record('mfa_disabled', 'auth.mfa_disabled', context, context.userId, metadata);
  }

  public async regenerateRecoveryCodes(
    context: UserPermissionContext,
    input: unknown,
    metadata: RequestMetadata,
  ): Promise<readonly string[]> {
    const parsed = passwordSchema.safeParse(input);
    if (!parsed.success) throw new AuthError('AUTH_PASSWORD_INVALID', 422, 'Password is invalid.');
    if (!context.mfaAuthenticatedAt) {
      throw new AuthError('AUTH_MFA_REQUIRED', 403, 'MFA authentication is required.');
    }
    await this.verifyPassword(context, parsed.data.password);
    const codes = this.primitive.generateRecoveryCodes();
    await this.database.transaction(async (client) => {
      await client.query('DELETE FROM mfa_recovery_codes WHERE user_id = $1', [context.userId]);
      for (const code of codes) {
        await client.query('INSERT INTO mfa_recovery_codes (user_id, code_hash) VALUES ($1, $2)', [
          context.userId,
          this.primitive.hashRecoveryCode(code),
        ]);
      }
    });
    await this.record(
      'recovery_codes_generated',
      'auth.recovery_codes_regenerated',
      context,
      context.userId,
      metadata,
    );
    return codes;
  }

  public async verifyRecoveryCode(
    context: UserPermissionContext,
    input: unknown,
    metadata: RequestMetadata,
  ): Promise<MfaVerificationResult> {
    const parsed = codeSchema.safeParse(input);
    if (!parsed.success) throw new AuthError('AUTH_MFA_INVALID', 401, 'Recovery code is invalid.');
    const used = await this.consumeRecoveryCode(context.userId, parsed.data.code, metadata);
    if (!used) throw new AuthError('AUTH_MFA_INVALID', 401, 'Recovery code is invalid.');
    await this.database.query('UPDATE sessions SET mfa_authenticated_at = now() WHERE id = $1', [
      context.sessionId,
    ]);
    await this.record(
      'recovery_code_used',
      'auth.recovery_code_used',
      context,
      context.userId,
      metadata,
    );
    return this.issueAssuredAccessToken(context, ['pwd', 'recovery_code']);
  }

  public async verifyLoginFactor(
    userId: string,
    code: string | undefined,
    recoveryCode: string | undefined,
    metadata: RequestMetadata,
  ): Promise<{ readonly mfa: boolean; readonly amr: readonly string[] }> {
    const method = await this.activeTotp(userId, true);
    if (!method) return { mfa: false, amr: ['pwd'] };
    if (recoveryCode) {
      if (!(await this.consumeRecoveryCode(userId, recoveryCode, metadata))) {
        throw new AuthError('AUTH_MFA_INVALID', 401, 'MFA code is invalid.');
      }
      return { mfa: true, amr: ['pwd', 'recovery_code'] };
    }
    if (!code) throw new AuthError('AUTH_MFA_REQUIRED', 401, 'MFA code is required.');
    await this.consumeAndValidateTotp(userId, method, code, metadata);
    return { mfa: true, amr: ['pwd', 'otp'] };
  }

  public async verifyTotpForStepUp(
    context: UserPermissionContext,
    code: string,
    metadata: RequestMetadata,
  ): Promise<void> {
    const method = await this.activeTotp(context.userId, true);
    if (!method) throw new AuthError('AUTH_MFA_NOT_ENROLLED', 403, 'MFA is not enrolled.');
    await this.consumeAndValidateTotp(context.userId, method, code, metadata);
    await this.database.query('UPDATE sessions SET mfa_authenticated_at = now() WHERE id = $1', [
      context.sessionId,
    ]);
  }

  private async activeTotp(userId: string, verified: boolean): Promise<TotpRow | undefined> {
    const result = await this.database.query<TotpRow>(
      `SELECT id, secret_ciphertext, verified_at
         FROM user_mfa_methods
        WHERE user_id = $1 AND method_type = 'totp' AND revoked_at IS NULL
          AND (($2::boolean AND verified_at IS NOT NULL)
            OR (NOT $2::boolean AND verified_at IS NULL))
        LIMIT 1`,
      [userId, verified],
    );
    return result.rows[0];
  }

  private async consumeAndValidateTotp(
    userId: string,
    method: TotpRow,
    code: string,
    metadata: RequestMetadata,
  ): Promise<void> {
    await this.rateLimits.consumeMfaAttempt(userId, metadata.ipAddress ?? 'unknown');
    const secret = await this.encryption.decrypt(method.secret_ciphertext);
    if (!this.primitive.validateTotp(secret, code)) {
      await this.audit.security(
        {
          userId,
          eventType: 'mfa_verification_failed',
          severity: 'medium',
        },
        metadata,
      );
      throw new AuthError('AUTH_MFA_INVALID', 401, 'MFA code is invalid.');
    }
    await this.rateLimits.resetMfa(userId);
    await this.database.query('UPDATE user_mfa_methods SET last_used_at = now() WHERE id = $1', [
      method.id,
    ]);
  }

  private async consumeRecoveryCode(
    userId: string,
    code: string,
    metadata: RequestMetadata,
  ): Promise<boolean> {
    await this.rateLimits.consumeMfaAttempt(userId, metadata.ipAddress ?? 'unknown');
    const result = await this.database.query(
      `UPDATE mfa_recovery_codes
          SET used_at = now()
        WHERE id = (
          SELECT id FROM mfa_recovery_codes
           WHERE user_id = $1 AND code_hash = $2 AND used_at IS NULL
           FOR UPDATE SKIP LOCKED
           LIMIT 1
        )`,
      [userId, this.primitive.hashRecoveryCode(code)],
    );
    if (result.rowCount === 1) {
      await this.rateLimits.resetMfa(userId);
    } else {
      await this.audit.security(
        {
          userId,
          eventType: 'mfa_verification_failed',
          severity: 'medium',
          details: { factor: 'recovery_code' },
        },
        metadata,
      );
    }
    return result.rowCount === 1;
  }

  private async verifyPassword(context: UserPermissionContext, password: string): Promise<void> {
    const result = await this.database.query<{ password_hash: string | null }>(
      `SELECT password_hash FROM users
        WHERE id = $1 AND organization_id = $2 AND deleted_at IS NULL`,
      [context.userId, context.organizationId],
    );
    const hash = result.rows[0]?.password_hash;
    if (!hash || !(await this.passwords.verify(hash, password))) {
      throw new AuthError('AUTH_PASSWORD_INVALID', 401, 'Current password is invalid.');
    }
  }

  private async issueAssuredAccessToken(
    context: UserPermissionContext,
    amr: readonly string[],
  ): Promise<MfaVerificationResult> {
    const refreshed = await this.permissions.resolve(
      context.userId,
      context.organizationId,
      context.sessionId,
      { mfaAuthenticatedAt: new Date(), amr, authTime: context.authTime },
    );
    return {
      accessToken: await this.tokens.sign({
        sub: refreshed.userId,
        org: refreshed.organizationId,
        sid: refreshed.sessionId,
        roles: refreshed.roles,
        permissionsVersion: 1,
        mfa: true,
        amr,
        authTime: context.authTime,
      }),
      expiresIn: this.config.ACCESS_TOKEN_TTL_SECONDS,
    };
  }

  private record(
    eventType: string,
    action: string,
    context: UserPermissionContext,
    resourceId: string,
    metadata: RequestMetadata,
  ): Promise<void> {
    return Promise.all([
      this.audit.audit(
        {
          organizationId: context.organizationId,
          actorUserId: context.userId,
          actorType: 'user',
          action,
          resourceType: 'mfa',
          resourceId,
        },
        metadata,
      ),
      this.audit.security(
        {
          organizationId: context.organizationId,
          userId: context.userId,
          eventType,
          severity: 'medium',
        },
        metadata,
      ),
    ]).then(() => undefined);
  }
}
