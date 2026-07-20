import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

process.env.NODE_ENV = 'development';
process.env.PULSE_OPENAPI_GENERATION = 'true';

const { bootstrap } = await import('../main.js');
const { currentOpenApiDocument } = await import('./openapi.document.js');
const app = await bootstrap();

try {
  await app.init();
  const serialized = `${JSON.stringify(currentOpenApiDocument(), null, 2)}\n`;
  const outputPath = resolve(process.cwd(), 'openapi/openapi.json');
  if (process.argv.includes('--check')) {
    const existing = await readFile(outputPath, 'utf8').catch(() => '');
    if (existing !== serialized) {
      process.stderr.write(
        'OpenAPI artifact is stale. Run pnpm --filter @pulse/api openapi:generate.\n',
      );
      process.exitCode = 1;
    } else {
      process.stdout.write('OpenAPI artifact is current.\n');
    }
  } else {
    await mkdir(resolve(process.cwd(), 'openapi'), { recursive: true });
    await writeFile(outputPath, serialized, 'utf8');
    process.stdout.write(`OpenAPI artifact written to ${outputPath}\n`);
  }
} finally {
  await app.close();
}
