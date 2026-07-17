import { z } from 'zod';

const publicConfigSchema = z.object({
  apiBaseUrl: z.url(),
  appName: z.string().trim().min(1).max(80),
  environment: z.enum(['development', 'staging', 'production']),
});

export type PublicConfig = z.infer<typeof publicConfigSchema>;

export const publicConfig: PublicConfig = publicConfigSchema.parse({
  apiBaseUrl: process.env.NEXT_PUBLIC_API_BASE_URL ?? 'http://localhost:3001/api/v1',
  appName: process.env.NEXT_PUBLIC_APP_NAME ?? 'Pulse Bildirim Yönetimi',
  environment: process.env.NEXT_PUBLIC_ENVIRONMENT ?? 'development',
});
