export const requiredDeploymentVariables = [
  'DEPLOYMENT_ENVIRONMENT',
  'DATABASE_URL',
  'REDIS_URL',
  'ADMIN_PUBLIC_URL',
  'API_PUBLIC_URL',
  'NEXT_PUBLIC_API_BASE_URL',
  'ALLOWED_ADMIN_ORIGINS',
  'WEB_PUSH_ALLOWED_ORIGINS',
  'WEB_PUSH_SERVICE_WORKER_PATH',
  'JWT_PRIVATE_KEY_PATH',
  'JWT_PUBLIC_KEY_PATH',
  'PASSWORD_PEPPER',
  'REFRESH_TOKEN_HMAC_SECRET',
  'MFA_ENCRYPTION_KEY',
  'MFA_RECOVERY_HMAC_SECRET',
  'API_KEY_HMAC_SECRET',
  'SUBSCRIPTION_ENCRYPTION_KEY',
  'NOTIFICATION_EVENT_HMAC_SECRET',
  'FIREBASE_CREDENTIALS_REFERENCE',
  'VAPID_PUBLIC_KEY',
  'VAPID_PRIVATE_KEY_REFERENCE',
] as const;

const placeholderPattern =
  /(?:<[^>]+>|replace[_ -]?with|change[_ -]?me|example\.invalid|placeholder|todo)/iu;

export interface ValidationResult {
  readonly errors: readonly string[];
  readonly warnings: readonly string[];
}

function origins(value: string | undefined): readonly string[] {
  return (value ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

export function validateDeploymentEnvironment(environment: NodeJS.ProcessEnv): ValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  for (const name of requiredDeploymentVariables) {
    const value = environment[name];
    if (!value) errors.push(`${name} is required.`);
    else if (placeholderPattern.test(value)) errors.push(`${name} contains a placeholder value.`);
  }
  const deployment = environment.DEPLOYMENT_ENVIRONMENT;
  if (!['staging', 'production'].includes(deployment ?? '')) {
    errors.push('DEPLOYMENT_ENVIRONMENT must be staging or production.');
  }
  if (deployment === 'production' && environment.PUSH_PROVIDER_MODE !== 'real') {
    errors.push('Production must use PUSH_PROVIDER_MODE=real.');
  }
  if (deployment === 'production' && environment.NODE_ENV !== 'production') {
    errors.push('Production deployment must use NODE_ENV=production.');
  }
  if (deployment === 'staging' && environment.NODE_ENV !== 'staging') {
    errors.push('Staging deployment must use NODE_ENV=staging.');
  }
  if (environment.AUTH_SECURE_COOKIE !== 'true') {
    errors.push('AUTH_SECURE_COOKIE must be true.');
  }
  if (environment.WEB_PUSH_SERVICE_WORKER_PATH !== '/push-service-worker.js') {
    errors.push('WEB_PUSH_SERVICE_WORKER_PATH must be /push-service-worker.js.');
  }
  const adminUrl = environment.ADMIN_PUBLIC_URL;
  const apiUrl = environment.API_PUBLIC_URL;
  const nextApi = environment.NEXT_PUBLIC_API_BASE_URL;
  if (apiUrl && nextApi && nextApi !== `${apiUrl.replace(/\/$/u, '')}/api/v1`) {
    errors.push('NEXT_PUBLIC_API_BASE_URL must match API_PUBLIC_URL plus /api/v1.');
  }
  if (adminUrl && !origins(environment.ALLOWED_ADMIN_ORIGINS).includes(adminUrl)) {
    errors.push('ALLOWED_ADMIN_ORIGINS must include ADMIN_PUBLIC_URL.');
  }
  if (adminUrl && !origins(environment.WEB_PUSH_ALLOWED_ORIGINS).includes(adminUrl)) {
    errors.push('WEB_PUSH_ALLOWED_ORIGINS must include ADMIN_PUBLIC_URL.');
  }
  if (!environment.STAGING_TEST_SUBSCRIPTION_ID) {
    warnings.push('Optional staging smoke test recipient is not configured.');
  }
  return { errors, warnings };
}

export function sanitizedResult(result: ValidationResult) {
  return { ok: result.errors.length === 0, errors: result.errors, warnings: result.warnings };
}
