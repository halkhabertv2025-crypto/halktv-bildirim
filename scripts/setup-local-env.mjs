import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const envPath = join(repositoryRoot, '.env');
const envExamplePath = join(repositoryRoot, '.env.example');
const localSecretDirectory = join(repositoryRoot, '.secrets', 'local');
const privateKeyPath = join(localSecretDirectory, 'jwt-private.pem');
const publicKeyPath = join(localSecretDirectory, 'jwt-public.pem');

function base64UrlKey() {
  return randomBytes(32).toString('base64url');
}

function hmacSecret() {
  return randomBytes(32).toString('hex');
}

function portablePath(path) {
  return path.split(sep).join('/');
}

function isPlaceholder(value) {
  return value.length === 0 || /^<[^>]+>$/u.test(value);
}

function valueOf(lines, name) {
  const prefix = `${name}=`;
  const line = lines.find((candidate) => candidate.startsWith(prefix));
  return line?.slice(prefix.length);
}

function setMissingOrPlaceholder(lines, name, createValue, updatedNames) {
  const prefix = `${name}=`;
  const index = lines.findIndex((line) => line.startsWith(prefix));
  const currentValue = index >= 0 ? lines[index].slice(prefix.length) : undefined;
  if (currentValue !== undefined && !isPlaceholder(currentValue)) return;
  const nextLine = `${prefix}${createValue()}`;
  if (index >= 0) lines[index] = nextLine;
  else lines.push(nextLine);
  updatedNames.push(name);
}

async function ensureJwtKeys(lines, updatedNames) {
  const configuredPrivateKey = valueOf(lines, 'JWT_PRIVATE_KEY_PATH');
  const configuredPublicKey = valueOf(lines, 'JWT_PUBLIC_KEY_PATH');
  if (
    configuredPrivateKey &&
    !isPlaceholder(configuredPrivateKey) &&
    configuredPublicKey &&
    !isPlaceholder(configuredPublicKey)
  ) {
    return false;
  }

  await mkdir(localSecretDirectory, { recursive: true });
  const { privateKey, publicKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });
  await Promise.all([
    writeFile(privateKeyPath, privateKey, { mode: 0o600 }),
    writeFile(publicKeyPath, publicKey, { mode: 0o600 }),
  ]);
  await Promise.all([
    chmod(privateKeyPath, 0o600).catch(() => undefined),
    chmod(publicKeyPath, 0o600).catch(() => undefined),
  ]);
  setMissingOrPlaceholder(
    lines,
    'JWT_PRIVATE_KEY_PATH',
    () => portablePath(privateKeyPath),
    updatedNames,
  );
  setMissingOrPlaceholder(
    lines,
    'JWT_PUBLIC_KEY_PATH',
    () => portablePath(publicKeyPath),
    updatedNames,
  );
  return true;
}

async function main() {
  const existing = await readFile(envPath, 'utf8').catch(() => readFile(envExamplePath, 'utf8'));
  const lines = existing.replaceAll('\r\n', '\n').trimEnd().split('\n');
  const updatedNames = [];

  setMissingOrPlaceholder(lines, 'SUBSCRIPTION_ENCRYPTION_KEY', base64UrlKey, updatedNames);
  setMissingOrPlaceholder(lines, 'NOTIFICATION_EVENT_HMAC_SECRET', hmacSecret, updatedNames);
  setMissingOrPlaceholder(lines, 'JWT_KEY_ID', () => 'local-development', updatedNames);
  setMissingOrPlaceholder(lines, 'REFRESH_TOKEN_HMAC_SECRET', hmacSecret, updatedNames);
  setMissingOrPlaceholder(lines, 'PASSWORD_PEPPER', hmacSecret, updatedNames);
  setMissingOrPlaceholder(lines, 'MFA_ENCRYPTION_KEY', base64UrlKey, updatedNames);
  setMissingOrPlaceholder(lines, 'MFA_RECOVERY_HMAC_SECRET', hmacSecret, updatedNames);
  setMissingOrPlaceholder(lines, 'API_KEY_HMAC_SECRET', hmacSecret, updatedNames);
  const generatedJwtKeys = await ensureJwtKeys(lines, updatedNames);

  await writeFile(envPath, `${lines.join('\n')}\n`, { mode: 0o600 });
  await chmod(envPath, 0o600).catch(() => undefined);

  console.log('Local development configuration is ready.');
  if (updatedNames.length > 0) {
    console.log(`Updated variables: ${updatedNames.join(', ')}`);
  }
  if (generatedJwtKeys) {
    console.log('Generated a local-only JWT key pair under .secrets/local.');
  }
  console.log('No secret values were printed.');
}

await main();
