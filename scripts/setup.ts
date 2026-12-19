/**
 * npm run setup — safe, repeatable project initialization.
 *
 *   npm run setup                  interactive
 *   npm run setup -- --yes         non-interactive (keeps template defaults, generates secrets)
 *   npm run setup -- --test        also prepare .env.test
 *   npm run setup -- --name=acme-api   set package.json "name"
 *   npm run setup -- --migrate     afterwards apply migrations + seed (needs a real DATABASE_URL)
 *
 * Guarantees: creates env files only if missing; otherwise only APPENDS missing keys.
 * Never modifies or prints existing values or secrets. Touches no other files
 * (package.json only with --name). Running it twice is a no-op.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { sameDatabase } from '../src/infrastructure/database/safety.js';
import { generateSecret, isPlaceholder, mergeEnvTemplate, parseEnvText } from './lib/env-file.js';

const args = new Set(process.argv.slice(2));
const flag = (name: string) => args.has(`--${name}`) || (name === 'yes' && args.has('-y'));
const option = (name: string) =>
  [...args].find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);

if (flag('help')) {
  console.log(readFileSync(new URL(import.meta.url), 'utf8').split('*/')[0]);
  process.exit(0);
}

const interactive = !flag('yes') && process.stdin.isTTY;
const rl = interactive ? createInterface({ input: process.stdin, output: process.stdout }) : null;

async function ask(question: string, fallback: string): Promise<string> {
  if (!rl) return fallback;
  const answer = (await rl.question(`  ${question}${fallback ? ` [${fallback}]` : ''}: `)).trim();
  return answer || fallback;
}

function checkNode() {
  const required = Number(readFileSync('.nvmrc', 'utf8').trim());
  const current = Number(process.versions.node.split('.')[0]);
  if (current !== required) {
    console.warn(
      `⚠ Node ${required} expected (.nvmrc), running ${process.versions.node}. Run "nvm use".`,
    );
  } else {
    console.log(`✔ Node ${process.versions.node}`);
  }
}

/** Values for keys that will be written. Prompts only for keys the merge will actually write. */
async function collectFill(file: string, template: string, existing: string | null) {
  const templateValues = parseEnvText(template);
  const pending =
    existing === null
      ? Object.keys(templateValues)
      : Object.keys(templateValues).filter((k) => !(k in parseEnvText(existing)));
  const willWrite = (key: string) => pending.includes(key);
  const fill: Record<string, string> = {};

  if (willWrite('JWT_ACCESS_SECRET')) fill.JWT_ACCESS_SECRET = generateSecret();

  if (file === '.env') {
    if (willWrite('APP_NAME'))
      fill.APP_NAME = await ask('Application name', templateValues.APP_NAME ?? '');
    if (willWrite('FRONTEND_URL')) {
      fill.FRONTEND_URL = await ask('Frontend URL', templateValues.FRONTEND_URL ?? '');
    }
    if (willWrite('DATABASE_URL')) {
      const url = await ask('DATABASE_URL (Neon: pooled string; leave empty to fill in later)', '');
      if (url) fill.DATABASE_URL = url;
    }
    if (willWrite('DIRECT_URL')) {
      const url = await ask(
        'DIRECT_URL (Neon: direct string; empty = same as DATABASE_URL)',
        fill.DATABASE_URL ?? '',
      );
      if (url) fill.DIRECT_URL = url;
    }
    if (willWrite('SEED_ADMIN_EMAIL')) {
      const email = await ask('Initial admin email for the seed (empty = no admin)', '');
      if (email) {
        fill.SEED_ADMIN_EMAIL = email;
        fill.SEED_ADMIN_PASSWORD = generateSecret(15); // 20 chars; stored in .env, never printed
      }
    }
  }
  return fill;
}

interface EnvPlan {
  file: string;
  isNew: boolean;
  result: ReturnType<typeof mergeEnvTemplate>;
  env: Record<string, string>;
}

/** Computes the new content of an env file WITHOUT writing anything (prompts if interactive). */
async function plan(file: string, templateFile: string): Promise<EnvPlan> {
  if (!existsSync(templateFile)) throw new Error(`${templateFile} is missing`);
  const template = readFileSync(templateFile, 'utf8');
  const existing = existsSync(file) ? readFileSync(file, 'utf8') : null;
  console.log(`\n${existing === null ? 'Creating' : 'Checking'} ${file}`);
  const result = mergeEnvTemplate(template, existing, await collectFill(file, template, existing));
  return { file, isNew: existing === null, result, env: parseEnvText(result.text) };
}

/**
 * Database safety validation, run BEFORE any file is written: the test environment must never
 * point at the development database (pooled and direct Neon hosts are treated as the same DB).
 */
function assertSeparateDatabases(dev: Record<string, string>, test: Record<string, string>) {
  const t = test.DATABASE_URL;
  if (!t || isPlaceholder(t)) return;
  for (const key of ['DATABASE_URL', 'DIRECT_URL']) {
    const d = dev[key];
    if (d && !isPlaceholder(d) && sameDatabase(t, d)) {
      throw new Error(
        `.env.test DATABASE_URL points at the development database (${key} in .env). Use a separate test database. No files were changed.`,
      );
    }
  }
}

function write({ file, isNew, result, env }: EnvPlan) {
  if (!result.changed) {
    console.log(`✔ ${file} is up to date — nothing changed`);
  } else {
    writeFileSync(file, result.text, { mode: 0o600 });
    console.log(
      `✔ ${file} ${isNew ? 'created' : 'updated'}; wrote: ${result.written.join(', ') || '(template defaults)'}`,
    );
  }
  // Report (never print values) what still needs attention.
  for (const key of ['DATABASE_URL', 'JWT_ACCESS_SECRET']) {
    if (key in env && isPlaceholder(env[key]))
      console.warn(`⚠ ${file}: ${key} still needs a real value`);
  }
  if (env.SEED_ADMIN_PASSWORD && result.written.includes('SEED_ADMIN_PASSWORD')) {
    console.log(`ℹ A random SEED_ADMIN_PASSWORD was generated and stored in ${file} (not shown).`);
  }
}

function renamePackage(name: string) {
  if (!/^(?:@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/.test(name)) {
    throw new Error(`"${name}" is not a valid npm package name`);
  }
  const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as { name: string };
  if (pkg.name === name) {
    console.log(`✔ package.json name is already "${name}"`);
    return;
  }
  pkg.name = name;
  writeFileSync('package.json', `${JSON.stringify(pkg, null, 2)}\n`);
  console.log(`✔ package.json name set to "${name}"`);
}

function npmRun(script: string) {
  const r = spawnSync('npm', ['run', script], {
    stdio: 'inherit',
    shell: process.platform === 'win32', // npm is a .cmd file there
  });
  if (r.status !== 0) throw new Error(`npm run ${script} failed`);
}

async function main() {
  console.log('Project setup\n');
  checkNode();

  const devPlan = await plan('.env', '.env.example');
  const wantTest =
    flag('test') ||
    (rl !== null &&
      /^y/i.test(await ask('Also prepare .env.test for integration tests? (y/N)', 'N')));
  const testPlan = wantTest ? await plan('.env.test', '.env.test.example') : null;

  // Validate everything first; write only when every check passed.
  if (testPlan) assertSeparateDatabases(devPlan.env, testPlan.env);
  write(devPlan);
  if (testPlan) {
    write(testPlan);
    if (testPlan.env.TEST_DATABASE_RESET_ALLOWED !== 'true') {
      console.log(
        'ℹ .env.test: set TEST_DATABASE_RESET_ALLOWED=true only after confirming its DATABASE_URL is a disposable test database.',
      );
    }
  }
  const devEnv = devPlan.env;

  const name = option('name');
  if (name) renamePackage(name);

  if (flag('migrate')) {
    if (isPlaceholder(devEnv.DATABASE_URL)) {
      console.warn('⚠ --migrate skipped: DATABASE_URL in .env is not configured yet.');
    } else {
      npmRun('db:migrate:deploy');
      npmRun('db:seed');
    }
  }

  console.log(
    '\nNext steps: fill in any ⚠ values above, then `npm run db:migrate:deploy`, `npm run db:seed`, `npm run dev`.',
  );
}

main()
  .catch((err: unknown) => {
    console.error(`✖ ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
  })
  .finally(() => rl?.close());
