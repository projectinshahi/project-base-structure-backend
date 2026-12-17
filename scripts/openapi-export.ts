/**
 * Writes the OpenAPI document to openapi/openapi.json — no database, no running server.
 * The frontend generates its API types from this file (openapi-typescript).
 *
 *   npm run openapi:export           write the file
 *   npm run openapi:export -- --check  exit 1 if the committed file is out of date (CI)
 *
 * Config validation needs some variables; harmless placeholders are used ONLY when unset,
 * and nothing connects to them (the Prisma pool is lazy). .env is deliberately not loaded,
 * so the output does not depend on a developer's local settings.
 */
import { readFile, writeFile, mkdir } from 'node:fs/promises';

const placeholders: Record<string, string> = {
  NODE_ENV: 'development',
  APP_NAME: 'Company Starter',
  FRONTEND_URL: 'http://localhost:3000',
  DATABASE_URL: 'postgresql://openapi:openapi@127.0.0.1:1/openapi_export_unused',
  JWT_ACCESS_SECRET: 'openapi-export-placeholder-not-a-secret-0000',
  LOG_LEVEL: 'silent',
};
for (const [key, value] of Object.entries(placeholders)) process.env[key] ??= value;

const { buildApiDocument } = await import('../src/openapi.js');
const output = new URL('../openapi/openapi.json', import.meta.url);
const json = `${JSON.stringify(buildApiDocument(), null, 2)}\n`;

if (process.argv.includes('--check')) {
  const current = await readFile(output, 'utf8').catch(() => '');
  if (current !== json) {
    console.error('openapi/openapi.json is out of date. Run: npm run openapi:export');
    process.exit(1);
  }
  console.log('openapi/openapi.json is up to date.');
} else {
  await mkdir(new URL('../openapi/', import.meta.url), { recursive: true });
  await writeFile(output, json);
  const doc = JSON.parse(json) as { paths: Record<string, object> };
  const operations = Object.values(doc.paths).reduce((n, p) => n + Object.keys(p).length, 0);
  console.log(`Wrote openapi/openapi.json (${operations.toString()} operations).`);
}
process.exit(0);
