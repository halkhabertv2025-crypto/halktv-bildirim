import { readFile } from 'node:fs/promises';
import { isMain, runCommand } from './process.js';

const patterns = [
  { name: 'private PEM key', expression: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/u },
  { name: 'cloud service-account private key', expression: /"private_key"\s*:\s*"-----BEGIN/u },
  {
    name: 'OneSignal REST key',
    expression:
      /ONESIGNAL_(?:REST_)?(?:API_)?KEY\s*[:=]\s*["']?(?!placeholder|example|synthetic|changeme)[A-Za-z0-9_-]{24,}/iu,
  },
  {
    name: 'VAPID private key',
    expression:
      /VAPID_PRIVATE_KEY\s*[:=]\s*["']?(?!_FILE|placeholder|example|synthetic|changeme)[A-Za-z0-9_-]{40,}/iu,
  },
  {
    name: 'raw push token',
    expression: /\b[A-Za-z0-9_-]{20,}:[A-Za-z0-9_-]{80,}\b/u,
  },
  {
    name: 'browser push endpoint',
    expression:
      /https:\/\/(?:fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|web\.push\.apple\.com)\/[^\s"'`]{20,}/iu,
  },
  {
    name: 'authorization header value',
    expression:
      /authorization\s*[:=]\s*["']?(?:Bearer|Basic)\s+(?!placeholder|example|synthetic)[A-Za-z0-9._~+/=-]{20,}/iu,
  },
  { name: 'AWS access key', expression: /\bAKIA[0-9A-Z]{16}\b/u },
  { name: 'GitHub token', expression: /\bgh[pousr]_[A-Za-z0-9]{36,255}\b/u },
  { name: 'Slack token', expression: /\bxox[baprs]-[A-Za-z0-9-]{20,}\b/u },
] as const;

export async function scanTrackedFiles(): Promise<readonly string[]> {
  const listed = await runCommand('git', [
    'ls-files',
    '-z',
    '--cached',
    '--others',
    '--exclude-standard',
  ]);
  if (listed.exitCode !== 0) throw new Error('Unable to list tracked files.');
  const files = listed.stdout.split('\0').filter(Boolean);
  const findings: string[] = [];
  for (const file of files) {
    if (file === 'pnpm-lock.yaml' || /\.(?:png|jpg|jpeg|gif|ico|woff2?)$/iu.test(file)) continue;
    const content = await readFile(file, 'utf8').catch(() => '');
    for (const pattern of patterns) {
      if (pattern.expression.test(content)) findings.push(`${file}: ${pattern.name}`);
    }
  }
  return findings;
}

if (isMain(import.meta.url)) {
  const findings = await scanTrackedFiles();
  if (findings.length > 0) {
    process.stderr.write(`${findings.join('\n')}\n`);
    process.exitCode = 1;
  } else {
    process.stdout.write('Credential scan passed: no scoped credential patterns found.\n');
  }
}
