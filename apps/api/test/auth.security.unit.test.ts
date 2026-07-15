import * as OTPAuth from 'otpauth';
import { describe, expect, it, vi } from 'vitest';
import { ApiKeyService } from '../src/auth/api-key.service.js';
import type { AuditService } from '../src/auth/audit.service.js';
import type { CidrRepository } from '../src/auth/cidr.repository.js';
import type { DatabaseService } from '../src/auth/database.service.js';
import { isTrustedProxy, matchesCidr, validateCidrs } from '../src/auth/ip-policy.service.js';
import { MfaPrimitiveService } from '../src/auth/mfa-primitive.service.js';
import { SecretEncryptionService } from '../src/auth/secret-encryption.service.js';
import { TokenService } from '../src/auth/token.service.js';
import { createAuthTestConfig } from './auth-test-helpers.js';

describe('Auth Phase 2 cryptographic primitives', () => {
  it('encrypts TOTP secrets with authenticated JWE and rejects a different key', async () => {
    const encryption = new SecretEncryptionService(createAuthTestConfig());
    const secret = 'JBSWY3DPEHPK3PXP';
    const ciphertext = await encryption.encrypt(secret);
    expect(ciphertext.toString('utf8')).not.toContain(secret);
    expect(await encryption.decrypt(ciphertext)).toBe(secret);
    const other = new SecretEncryptionService(
      createAuthTestConfig({ MFA_ENCRYPTION_KEY: Buffer.alloc(32, 9).toString('base64url') }),
    );
    await expect(other.decrypt(ciphertext)).rejects.toThrow();
  });

  it('validates TOTP with a one-step clock-skew window', () => {
    const primitive = new MfaPrimitiveService(createAuthTestConfig({ MFA_TOTP_WINDOW: '1' }));
    const setup = primitive.createTotp('auth-unit@example.test');
    const totp = new OTPAuth.TOTP({
      issuer: 'Halk TV Bildirim',
      label: 'auth-unit@example.test',
      algorithm: 'SHA1',
      digits: 6,
      period: 30,
      secret: OTPAuth.Secret.fromBase32(setup.secret),
    });
    expect(primitive.validateTotp(setup.secret, totp.generate())).toBe(true);
    expect(primitive.validateTotp(setup.secret, '000000')).toBe(false);
  });

  it('hashes normalized recovery codes with a keyed SHA-256 HMAC', () => {
    const primitive = new MfaPrimitiveService(createAuthTestConfig());
    const hash = primitive.hashRecoveryCode('ABCDE-FGHIJ-KLMNO-PQRST');
    expect(hash).toMatch(/^[0-9a-f]{64}$/u);
    expect(primitive.hashRecoveryCode(' abcde fghij klmno pqrst ')).toBe(hash);
    expect(
      new MfaPrimitiveService(
        createAuthTestConfig({
          MFA_RECOVERY_HMAC_SECRET: 'different-recovery-hmac-secret-32-characters',
        }),
      ).hashRecoveryCode('ABCDE-FGHIJ-KLMNO-PQRST'),
    ).not.toBe(hash);
  });

  it('binds step-up tokens to user, organization, session, action and resource', async () => {
    const tokens = new TokenService(createAuthTestConfig());
    const input = {
      userId: crypto.randomUUID(),
      organizationId: crypto.randomUUID(),
      sessionId: crypto.randomUUID(),
      action: 'api_keys.rotate',
      resourceId: crypto.randomUUID(),
      recipientCount: 42,
      notificationVersion: 3,
      oneTime: true,
      authTime: Math.floor(Date.now() / 1000),
    };
    const claims = await tokens.verifyStepUp(await tokens.signStepUp(input));
    expect(claims).toMatchObject({
      sub: input.userId,
      org: input.organizationId,
      sid: input.sessionId,
      action: input.action,
      resourceId: input.resourceId,
      recipientCount: 42,
      notificationVersion: 3,
      oneTime: true,
    });
  });

  it('rejects an expired step-up token', async () => {
    vi.useFakeTimers();
    try {
      const issuedAt = new Date('2026-07-15T10:00:00.000Z');
      vi.setSystemTime(issuedAt);
      const tokens = new TokenService(createAuthTestConfig({ STEP_UP_TTL_SECONDS: '1' }));
      const token = await tokens.signStepUp({
        userId: crypto.randomUUID(),
        organizationId: crypto.randomUUID(),
        sessionId: crypto.randomUUID(),
        action: 'test.protected',
        oneTime: true,
        authTime: Math.floor(issuedAt.getTime() / 1000),
      });
      vi.setSystemTime(new Date(issuedAt.getTime() + 2_000));
      await expect(tokens.verifyStepUp(token)).rejects.toMatchObject({
        code: 'AUTH_STEP_UP_INVALID',
      });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('Auth Phase 2 API key and network primitives', () => {
  it('parses and hashes API keys without retaining plaintext', () => {
    const config = createAuthTestConfig();
    const service = new ApiKeyService(
      config,
      {} as DatabaseService,
      {} as CidrRepository,
      {} as AuditService,
    );
    const raw = `hktv_live_abcdef_${Buffer.alloc(32, 4).toString('base64url')}`;
    expect(service.parse(raw)).toBe(true);
    expect(service.parse('hktv_live_bad')).toBe(false);
    expect(service.hash(raw)).toMatch(/^[0-9a-f]{64}$/u);
    expect(service.hash(raw)).not.toContain(raw);
  });

  it('matches IPv4, IPv6 and trusted proxy CIDRs and rejects malformed CIDRs', () => {
    expect(matchesCidr('192.0.2.20', '192.0.2.0/24')).toBe(true);
    expect(matchesCidr('192.0.3.20', '192.0.2.0/24')).toBe(false);
    expect(matchesCidr('2001:db8::42', '2001:db8::/32')).toBe(true);
    expect(isTrustedProxy('127.0.0.1', ['127.0.0.1/32', '::1/128'])).toBe(true);
    expect(isTrustedProxy('198.51.100.10', ['127.0.0.1/32'])).toBe(false);
    expect(validateCidrs(['192.0.2.0/24', '2001:db8::/32'])).toBe(true);
    expect(validateCidrs(['not-a-cidr'])).toBe(false);
  });
});
