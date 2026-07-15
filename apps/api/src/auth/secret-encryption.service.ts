import { Inject, Injectable } from '@nestjs/common';
import { CompactEncrypt, compactDecrypt } from 'jose';
import { APP_CONFIG, type AuthConfig } from './auth.types.js';

@Injectable()
export class SecretEncryptionService {
  private readonly key: Uint8Array;

  public constructor(@Inject(APP_CONFIG) config: AuthConfig) {
    const key = Buffer.from(config.MFA_ENCRYPTION_KEY, 'base64url');
    if (key.length !== 32) {
      throw new Error('MFA encryption key must contain exactly 32 bytes.');
    }
    this.key = key;
  }

  public async encrypt(plaintext: string): Promise<Buffer> {
    const compact = await new CompactEncrypt(new TextEncoder().encode(plaintext))
      .setProtectedHeader({ alg: 'dir', enc: 'A256GCM', typ: 'pulse-secret+jwe' })
      .encrypt(this.key);
    return Buffer.from(compact, 'utf8');
  }

  public async decrypt(ciphertext: Buffer): Promise<string> {
    const result = await compactDecrypt(ciphertext.toString('utf8'), this.key, {
      keyManagementAlgorithms: ['dir'],
      contentEncryptionAlgorithms: ['A256GCM'],
    });
    if (result.protectedHeader.typ !== 'pulse-secret+jwe') {
      throw new Error('Encrypted secret envelope type is invalid.');
    }
    return new TextDecoder().decode(result.plaintext);
  }
}
