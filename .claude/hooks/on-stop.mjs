/**
 * Claude Code Stop hook: when source files changed, runs the type check and the tests related to
 * them. Failures go back to Claude once (exit code 2). Skips when nothing changed since the last
 * successful run. Turn off with CLAUDE_HOOKS=off.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';

if (process.env.CLAUDE_HOOKS === 'off') process.exit(0);
if (JSON.parse(readFileSync(0, 'utf8')).stop_hook_active) process.exit(0); // never loop
const root = process.env.CLAUDE_PROJECT_DIR ?? process.cwd();
process.chdir(root);
if (!existsSync('node_modules/typescript') || !existsSync('.git')) process.exit(0);

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).split('\n');
const files = [
  ...git('diff', '--name-only', '--diff-filter=d', 'HEAD'),
  ...git('ls-files', '--others', '--exclude-standard'),
].filter((f) => /^(src|scripts|tests)\/.*\.tsx?$/.test(f) && existsSync(f));
if (files.length === 0) process.exit(0);

const stampFile = 'node_modules/.cache/claude-on-stop';
const stamp = files.map((f) => `${f}:${statSync(f).mtimeMs}`).join('\n');
if (existsSync(stampFile) && readFileSync(stampFile, 'utf8') === stamp) process.exit(0);

const check = (name, ...args) => {
  const result = spawnSync(process.execPath, args, { encoding: 'utf8' });
  if (result.status === 0) return;
  console.error(`${name} failed:\n${`${result.stdout}${result.stderr}`.slice(-4000)}`);
  process.exit(2);
};
// The backend keeps its database tests in a separate Vitest project; run only the unit project.
const project = existsSync('tests/integration') ? ['--project', 'unit'] : [];
check('Type check', 'node_modules/typescript/bin/tsc', '--noEmit');
check(
  'Tests',
  'node_modules/vitest/vitest.mjs',
  'related',
  '--run',
  '--passWithNoTests',
  ...project,
  ...files,
);

mkdirSync('node_modules/.cache', { recursive: true });
writeFileSync(stampFile, stamp);
