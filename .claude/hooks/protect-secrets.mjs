/**
 * Claude Code PreToolUse hook: keeps secrets out of the conversation.
 * Blocks file tools and shell commands that touch .env files, PRIVATE_ENV.md, keys or
 * certificates. The *.example templates stay readable. Not affected by CLAUDE_HOOKS=off.
 * A safety net against accidents, not a security boundary.
 */
import { readFileSync } from 'node:fs';

const { tool_input: input = {} } = JSON.parse(readFileSync(0, 'utf8'));

// .env, .env.local, .env.test … but not .env.example / .env.test.example
const ENV_FILE = String.raw`\.env(?:\.(?!(?:[\w-]+\.)?example(?![\w.-]))[\w.*?-]+|[*?]+)?`;
const NAMES = String.raw`(?:${ENV_FILE}|PRIVATE_ENV\.md|[\w.*-]+\.(?:pem|p12|pfx)|id_(?:rsa|ed25519|ecdsa))`;
const SECRET_PATH = new RegExp(String.raw`(?:^|[\\/])(?:${NAMES}|[\w.*-]+\.key)$`, 'i');
const IN_COMMAND = new RegExp(
  String.raw`(?:^|[\s"'=/\\<>(:@{,])(${NAMES})(?=$|[\s"'` + '`' + String.raw`);|&<>:,}])`,
  'i',
);
// Commands that only use the name, or load the file without showing it.
const HARMLESS = /^\s*(?:git (?:check-ignore|status|commit)|ls|test|\[|npm run setup)\b/;

const block = (name) => {
  console.error(
    `Blocked: ${name} may contain secrets. Refer to variables by name (see ENV_SETUP.md) and ask ` +
      'the user to check or change values themselves. [.claude/hooks/protect-secrets.mjs]',
  );
  process.exit(2);
};

for (const path of [input.file_path, input.notebook_path, input.path, input.glob]) {
  if (typeof path === 'string' && SECRET_PATH.test(path.trim())) block(path);
}
if (typeof input.command === 'string') {
  for (const part of input.command.split(/&&|\|\||[;|]/)) {
    if (HARMLESS.test(part)) continue;
    const match = IN_COMMAND.exec(part.replace(/--env-file(?:-if-exists)?=\S+/g, ''));
    if (match) block(match[1]);
  }
}
