import { describe, expect, it } from 'vitest';
import { parseConfig } from '../src/index.js';

describe('parseConfig', () => {
  it('accepts local mock configuration', () => {
    expect(
      parseConfig({ DATABASE_URL: 'postgresql://localhost/pulse', REDIS_URL: 'redis://localhost' })
        .PUSH_PROVIDER_MODE,
    ).toBe('mock');
  });
  it('rejects a real provider mode', () => {
    expect(() =>
      parseConfig({
        DATABASE_URL: 'postgresql://localhost/pulse',
        REDIS_URL: 'redis://localhost',
        PUSH_PROVIDER_MODE: 'fcm',
      }),
    ).toThrow();
  });
});
