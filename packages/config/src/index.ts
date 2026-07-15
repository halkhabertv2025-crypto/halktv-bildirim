import { z } from 'zod';

const environmentSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'staging', 'production']).default('development'),
  DATABASE_URL: z.url().startsWith('postgresql://'),
  REDIS_URL: z.url().startsWith('redis://'),
  PUSH_PROVIDER_MODE: z.literal('mock').default('mock'),
});

export type AppConfig = z.infer<typeof environmentSchema>;

export function parseConfig(input: Record<string, string | undefined>): AppConfig {
  return environmentSchema.parse(input);
}
