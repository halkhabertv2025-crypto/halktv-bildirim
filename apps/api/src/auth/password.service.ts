import { Inject, Injectable } from '@nestjs/common';
import { hash, verify, argon2id } from 'argon2';
import { APP_CONFIG, AuthError, type AuthConfig } from './auth.types.js';

const trivialPasswords = new Set([
  '123456789012',
  'administrator',
  'changeme1234',
  'development123',
  'password1234',
  'qwertyuiop12',
]);

@Injectable()
export class PasswordService {
  private dummyHashPromise: Promise<string> | undefined;

  public constructor(@Inject(APP_CONFIG) private readonly config: AuthConfig) {}

  public validate(password: string): void {
    if (
      password.length < 12 ||
      password.length > 128 ||
      trivialPasswords.has(password.trim().toLowerCase())
    ) {
      throw new AuthError(
        'AUTH_PASSWORD_INVALID',
        422,
        'Password does not meet the security requirements.',
      );
    }
  }

  public async hash(password: string): Promise<string> {
    this.validate(password);
    return hash(this.peppered(password), {
      type: argon2id,
      memoryCost: this.config.PASSWORD_ARGON2_MEMORY_KIB,
      timeCost: this.config.PASSWORD_ARGON2_TIME_COST,
      parallelism: this.config.PASSWORD_ARGON2_PARALLELISM,
    });
  }

  public async verify(passwordHash: string, password: string): Promise<boolean> {
    try {
      return await verify(passwordHash, this.peppered(password));
    } catch {
      return false;
    }
  }

  public async verifyDummy(password: string): Promise<void> {
    this.dummyHashPromise ??= hash(this.peppered('non-usable-dummy-password-value'), {
      type: argon2id,
      memoryCost: this.config.PASSWORD_ARGON2_MEMORY_KIB,
      timeCost: this.config.PASSWORD_ARGON2_TIME_COST,
      parallelism: this.config.PASSWORD_ARGON2_PARALLELISM,
    });
    await this.verify(await this.dummyHashPromise, password);
  }

  private peppered(password: string): string {
    return `${password}\u0000${this.config.PASSWORD_PEPPER}`;
  }
}
