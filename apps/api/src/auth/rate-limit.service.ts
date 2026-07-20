import { createHmac } from 'node:crypto';
import { Inject, Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { createClient } from 'redis';
import { APP_CONFIG, AuthError, type AuthConfig } from './auth.types.js';

@Injectable()
export class RateLimitService implements OnModuleInit, OnModuleDestroy {
  private readonly client;

  public constructor(@Inject(APP_CONFIG) private readonly config: AuthConfig) {
    this.client = createClient({ url: config.REDIS_URL });
  }

  public async onModuleInit(): Promise<void> {
    if (!this.client.isOpen) {
      await this.client.connect();
    }
  }

  public async consumeLoginAttempt(ipAddress: string, normalizedEmail: string): Promise<number> {
    const emailKey = this.key('email', normalizedEmail);
    const ipKey = this.key('ip', ipAddress);
    const [emailCount, ipCount] = await Promise.all([
      this.increment(emailKey),
      this.increment(ipKey),
    ]);

    if (
      emailCount > this.config.LOGIN_RATE_LIMIT_MAX ||
      ipCount > this.config.LOGIN_RATE_LIMIT_MAX
    ) {
      throw new AuthError('RATE_LIMITED', 429, 'Too many authentication attempts.');
    }
    return emailCount;
  }

  public async resetAccount(normalizedEmail: string): Promise<void> {
    await this.client.del(this.key('email', normalizedEmail));
  }

  public async consumeMfaAttempt(userId: string, ipAddress: string): Promise<void> {
    const [userCount, ipCount] = await Promise.all([
      this.increment(this.key('mfa-user', userId), this.config.MFA_RATE_LIMIT_WINDOW_SECONDS),
      this.increment(this.key('mfa-ip', ipAddress), this.config.MFA_RATE_LIMIT_WINDOW_SECONDS),
    ]);
    if (userCount > this.config.MFA_RATE_LIMIT_MAX || ipCount > this.config.MFA_RATE_LIMIT_MAX) {
      throw new AuthError('RATE_LIMITED', 429, 'Too many MFA attempts.');
    }
  }

  public async resetMfa(userId: string): Promise<void> {
    await this.client.del(this.key('mfa-user', userId));
  }

  public async consumeStepUp(jti: string, expiresInSeconds: number): Promise<boolean> {
    const result = await this.client.set(this.key('step-up', jti), 'used', {
      NX: true,
      EX: Math.max(1, expiresInSeconds),
    });
    return result === 'OK';
  }

  public async consumeSdkAttempt(
    dimension: string,
    value: string,
    maximum: number,
    windowSeconds = 60,
  ): Promise<void> {
    const count = await this.increment(this.key(`sdk-${dimension}`, value), windowSeconds);
    if (count > maximum) {
      throw new AuthError('RATE_LIMITED', 429, 'Too many SDK requests.');
    }
  }

  private key(dimension: string, value: string): string {
    const fingerprint = createHmac('sha256', this.config.REFRESH_TOKEN_HMAC_SECRET)
      .update(value)
      .digest('hex');
    return `pulse:auth:${dimension}:${fingerprint}`;
  }

  private async increment(
    key: string,
    windowSeconds = this.config.LOGIN_RATE_LIMIT_WINDOW_SECONDS,
  ): Promise<number> {
    const count = await this.client.incr(key);
    if (count === 1) {
      await this.client.expire(key, windowSeconds);
    }
    return count;
  }

  public async onModuleDestroy(): Promise<void> {
    if (this.client.isOpen) {
      await this.client.quit().catch(() => {
        this.client.destroy();
      });
    }
  }
}
