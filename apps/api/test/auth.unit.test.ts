import { SignJWT, importPKCS8 } from 'jose';
import { describe, expect, it } from 'vitest';
import { PasswordService } from '../src/auth/password.service.js';
import { TokenService } from '../src/auth/token.service.js';
import { createAuthTestConfig } from './auth-test-helpers.js';

describe('Auth cryptographic services', () => {
  it('hashes and verifies passwords with Argon2id and a server-side pepper', async () => {
    const config = createAuthTestConfig();
    const passwords = new PasswordService(config);
    const password = 'Unique-test-password-42!';
    const passwordHash = await passwords.hash(password);

    expect(passwordHash).toMatch(/^\$argon2id\$/u);
    expect(await passwords.verify(passwordHash, password)).toBe(true);
    expect(await passwords.verify(passwordHash, 'Wrong-test-password-42!')).toBe(false);
    expect(
      await new PasswordService(
        createAuthTestConfig({ PASSWORD_PEPPER: 'different-password-pepper-32-characters-value' }),
      ).verify(passwordHash, password),
    ).toBe(false);
  });

  it('centralizes password length and trivial-password rejection', () => {
    const passwords = new PasswordService(createAuthTestConfig());
    expect(() => {
      passwords.validate('short');
    }).toThrow();
    expect(() => {
      passwords.validate('password1234');
    }).toThrow();
    expect(() => {
      passwords.validate('A'.repeat(129));
    }).toThrow();
    expect(() => {
      passwords.validate('Valid-password-42!');
    }).not.toThrow();
  });

  it('signs and verifies the required access-token claims', async () => {
    const service = new TokenService(createAuthTestConfig());
    const token = await service.sign({
      sub: crypto.randomUUID(),
      org: crypto.randomUUID(),
      sid: crypto.randomUUID(),
      roles: ['viewer'],
      permissionsVersion: 1,
    });
    const claims = await service.verify(token);
    expect(claims.roles).toEqual(['viewer']);
    expect(claims.jti).toMatch(/^[0-9a-f-]{36}$/u);
  });

  it('rejects invalid issuer, audience and expired JWTs without leaking crypto errors', async () => {
    const config = createAuthTestConfig();
    const service = new TokenService(config);
    const valid = await service.sign({
      sub: crypto.randomUUID(),
      org: crypto.randomUUID(),
      sid: crypto.randomUUID(),
      roles: [],
      permissionsVersion: 1,
    });
    await expect(
      new TokenService(createAuthTestConfig({ JWT_ISSUER: 'https://wrong.example.test' })).verify(
        valid,
      ),
    ).rejects.toMatchObject({ code: 'AUTH_TOKEN_INVALID' });
    await expect(
      new TokenService(createAuthTestConfig({ JWT_AUDIENCE: 'wrong-audience' })).verify(valid),
    ).rejects.toMatchObject({ code: 'AUTH_TOKEN_INVALID' });

    const privateKey = config.JWT_PRIVATE_KEY;
    if (!privateKey) {
      throw new Error('Test private key is missing.');
    }
    const expired = await new SignJWT({
      org: crypto.randomUUID(),
      sid: crypto.randomUUID(),
      roles: [],
      permissionsVersion: 1,
    })
      .setProtectedHeader({ alg: 'RS256', kid: config.JWT_KEY_ID })
      .setIssuer(config.JWT_ISSUER)
      .setAudience(config.JWT_AUDIENCE)
      .setSubject(crypto.randomUUID())
      .setJti(crypto.randomUUID())
      .setIssuedAt(Math.floor(Date.now() / 1000) - 120)
      .setExpirationTime(Math.floor(Date.now() / 1000) - 60)
      .sign(await importPKCS8(privateKey, 'RS256'));
    await expect(service.verify(expired)).rejects.toMatchObject({ code: 'AUTH_TOKEN_EXPIRED' });
  });

  it('generates opaque 256-bit refresh tokens and keyed deterministic hashes', () => {
    const service = new TokenService(createAuthTestConfig());
    const token = service.generateRefreshToken();
    expect(Buffer.from(token, 'base64url')).toHaveLength(32);
    expect(service.hashRefreshToken(token)).toMatch(/^[0-9a-f]{64}$/u);
    expect(service.hashRefreshToken(token)).toBe(service.hashRefreshToken(token));
    expect(
      new TokenService(
        createAuthTestConfig({
          REFRESH_TOKEN_HMAC_SECRET: 'different-refresh-hmac-secret-32-character-value',
        }),
      ).hashRefreshToken(token),
    ).not.toBe(service.hashRefreshToken(token));
  });
});
