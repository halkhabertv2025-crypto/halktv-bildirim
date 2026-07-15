import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';
import { AuditService } from './audit.service.js';
import { DatabaseService } from './database.service.js';
import { MfaService } from './mfa.service.js';
import { PasswordService } from './password.service.js';
import { TokenService } from './token.service.js';
import {
  APP_CONFIG,
  AuthError,
  type AuthConfig,
  type RequestMetadata,
  type UserPermissionContext,
} from './auth.types.js';

const bindingSchema = z.object({
  action: z.string().trim().min(1).max(120),
  resourceId: z.uuid().optional(),
  recipientCount: z.number().int().nonnegative().optional(),
  notificationVersion: z.number().int().positive().optional(),
  oneTime: z.boolean().default(true),
});
const passwordStepUpSchema = bindingSchema.extend({ password: z.string().min(1).max(128) });
const mfaStepUpSchema = bindingSchema.extend({ code: z.string().min(1).max(64) });

@Injectable()
export class StepUpService {
  public constructor(
    @Inject(APP_CONFIG) private readonly config: AuthConfig,
    private readonly database: DatabaseService,
    private readonly passwords: PasswordService,
    private readonly mfa: MfaService,
    private readonly tokens: TokenService,
    private readonly audit: AuditService,
  ) {}

  public async withPassword(
    context: UserPermissionContext,
    input: unknown,
    metadata: RequestMetadata,
  ): Promise<Record<string, unknown>> {
    const parsed = passwordStepUpSchema.safeParse(input);
    if (!parsed.success) {
      throw new AuthError('AUTH_STEP_UP_INVALID', 422, 'Step-up request is invalid.');
    }
    const result = await this.database.query<{ password_hash: string | null }>(
      'SELECT password_hash FROM users WHERE id = $1 AND organization_id = $2 AND deleted_at IS NULL',
      [context.userId, context.organizationId],
    );
    const hash = result.rows[0]?.password_hash;
    if (!hash || !(await this.passwords.verify(hash, parsed.data.password))) {
      await this.record(context, 'step_up_failure', 'auth.step_up_failure', metadata, {
        method: 'password',
      });
      throw new AuthError('AUTH_STEP_UP_INVALID', 401, 'Step-up authentication failed.');
    }
    return this.issue(context, parsed.data, 'password', metadata);
  }

  public async withMfa(
    context: UserPermissionContext,
    input: unknown,
    metadata: RequestMetadata,
  ): Promise<Record<string, unknown>> {
    const parsed = mfaStepUpSchema.safeParse(input);
    if (!parsed.success) {
      throw new AuthError('AUTH_STEP_UP_INVALID', 422, 'Step-up request is invalid.');
    }
    try {
      await this.mfa.verifyTotpForStepUp(context, parsed.data.code, metadata);
    } catch (error: unknown) {
      await this.record(context, 'step_up_failure', 'auth.step_up_failure', metadata, {
        method: 'mfa',
      });
      throw error;
    }
    return this.issue(context, parsed.data, 'mfa', metadata);
  }

  private async issue(
    context: UserPermissionContext,
    binding: z.infer<typeof bindingSchema>,
    method: 'password' | 'mfa',
    metadata: RequestMetadata,
  ): Promise<Record<string, unknown>> {
    const authTime = Math.floor(Date.now() / 1000);
    const token = await this.tokens.signStepUp({
      userId: context.userId,
      organizationId: context.organizationId,
      sessionId: context.sessionId,
      action: binding.action,
      ...(binding.resourceId ? { resourceId: binding.resourceId } : {}),
      ...(binding.recipientCount !== undefined ? { recipientCount: binding.recipientCount } : {}),
      ...(binding.notificationVersion !== undefined
        ? { notificationVersion: binding.notificationVersion }
        : {}),
      oneTime: binding.oneTime,
      authTime,
    });
    await this.record(context, 'step_up_success', 'auth.step_up_success', metadata, {
      method,
      action: binding.action,
    });
    return { confirmationToken: token, expiresIn: this.config.STEP_UP_TTL_SECONDS };
  }

  private record(
    context: UserPermissionContext,
    eventType: string,
    action: string,
    metadata: RequestMetadata,
    details: Readonly<Record<string, string>>,
  ): Promise<void> {
    return Promise.all([
      this.audit.audit(
        {
          organizationId: context.organizationId,
          actorUserId: context.userId,
          actorType: 'user',
          action,
          resourceType: 'step_up',
          metadata: details,
        },
        metadata,
      ),
      this.audit.security(
        {
          organizationId: context.organizationId,
          userId: context.userId,
          eventType,
          severity: eventType.endsWith('failure') ? 'medium' : 'low',
          details,
        },
        metadata,
      ),
    ]).then(() => undefined);
  }
}
