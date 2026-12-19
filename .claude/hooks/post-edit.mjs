/**
 * Claude Code PostToolUse hook: formats the edited file with Prettier and lints it with ESLint.
 * Lint errors are returned to Claude (exit code 2). Turn off with CLAUDE_HOOKS=off.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute, relative } from 'node:path';

if (process.env.CLAUDE_HOOKS === 'off') process.exit(0);
const root = process.env.CLAUDE_PROJECT_DIR ?? process.cwd();
const file = JSON.parse(readFileSync(0, 'utf8')).tool_input?.file_path;
const inside =
  file && !/^\.\.|node_modules/.test(relative(root, file)) && !isAbsolute(relative(root, file));
const prettier = `${root}/node_modules/prettier/bin/prettier.cjs`;
if (!inside || !existsSync(file) || !existsSync(prettier)) process.exit(0);

const run = (...args) => spawnSync(process.execPath, args, { cwd: root, encoding: 'utf8' });

run(prettier, '--write', '--ignore-unknown', '--log-level', 'silent', file);
if (/\.[cm]?[jt]sx?$/.test(file)) {
  const lint = run(`${root}/node_modules/eslint/bin/eslint.js`, '--no-warn-ignored', file);
  if (lint.status !== 0) {
    console.error(`ESLint:\n${lint.stdout}${lint.stderr}`.slice(0, 4000));
    process.exit(2);
  }
}
