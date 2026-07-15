import { createHmac, randomBytes } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import * as OTPAuth from 'otpauth';
import { APP_CONFIG, type AuthConfig } from './auth.types.js';

export interface TotpSetup {
  readonly secret: string;
  readonly uri: string;
}

@Injectable()
export class MfaPrimitiveService {
  public constructor(@Inject(APP_CONFIG) private readonly config: AuthConfig) {}

  public createTotp(label: string): TotpSetup {
    const secret = new OTPAuth.Secret({ size: 20 });
    const totp = this.totp(secret, label);
    return { secret: secret.base32, uri: totp.toString() };
  }

  public validateTotp(secretBase32: string, code: string): boolean {
    if (!/^\d{6}$/u.test(code)) return false;
    const delta = this.totp(OTPAuth.Secret.fromBase32(secretBase32), 'user').validate({
      token: code,
      window: this.config.MFA_TOTP_WINDOW,
    });
    return delta !== null;
  }

  public generateRecoveryCodes(): readonly string[] {
    return Array.from({ length: 10 }, () => {
      const value = randomBytes(10).toString('hex').toUpperCase();
      return `${value.slice(0, 5)}-${value.slice(5, 10)}-${value.slice(10, 15)}-${value.slice(15)}`;
    });
  }

  public hashRecoveryCode(code: string): string {
    return createHmac('sha256', this.config.MFA_RECOVERY_HMAC_SECRET)
      .update(this.normalizeRecoveryCode(code))
      .digest('hex');
  }

  public normalizeRecoveryCode(code: string): string {
    return code.replace(/[-\s]/gu, '').toUpperCase();
  }

  private totp(secret: OTPAuth.Secret, label: string): OTPAuth.TOTP {
    return new OTPAuth.TOTP({
      issuer: 'Pulse Notification Platform',
      label,
      algorithm: 'SHA1',
      digits: 6,
      period: 30,
      secret,
    });
  }
}
