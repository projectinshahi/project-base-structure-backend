import { randomBytes } from 'node:crypto';
import { parseEnv } from 'node:util';

/** Values that clearly came from a template and must be replaced before real use. */
export function isPlaceholder(value: string | undefined): boolean {
  if (value === undefined || value.trim() === '') return true;
  return /USER:PASSWORD@HOST|change[-_ ]?me|placeholder|replace[-_ ]?me|your[-_]/i.test(value);
}

export function generateSecret(bytes = 48): string {
  return randomBytes(bytes).toString('base64url');
}

export function parseEnvText(text: string): Record<string, string> {
  return parseEnv(text) as Record<string, string>;
}

/**
 * Node's env parser has no escape sequences, so pick a quote character the value does not
 * contain. Values that cannot be represented safely are rejected rather than corrupted.
 */
export function formatValue(value: string): string {
  if (/[\r\n]/.test(value)) throw new Error('env values must be single-line');
  if (!/[\s#"'`]/.test(value)) return value;
  const quote = ['"', "'", '`'].find((q) => !value.includes(q));
  if (!quote) throw new Error('env value contains every quote character and cannot be written');
  return `${quote}${value}${quote}`;
}

const LINE = /^(\s*)([A-Za-z_][A-Za-z0-9_]*)=(.*)$/;

export interface MergeResult {
  text: string;
  /** Keys written by this merge (new file: keys whose template value was replaced). */
  written: string[];
  changed: boolean;
}

/**
 * Builds the content of an env file from its template WITHOUT touching existing values.
 *  - existing === null → new file = template, with `fill` (the user's answers and generated
 *    secrets) applied wherever it differs from the template value.
 *  - existing present  → existing text unchanged; template keys missing from it are APPENDED
 *    (using `fill` or the template default). Existing keys are never modified.
 */
export function mergeEnvTemplate(
  template: string,
  existing: string | null,
  fill: Record<string, string>,
  now = new Date(),
): MergeResult {
  if (existing === null) {
    const written: string[] = [];
    const lines = template.split('\n').map((line) => {
      const m = LINE.exec(line);
      if (!m) return line;
      const [, indent = '', key = '', raw = ''] = m;
      const templateValue = parseEnvText(`${key}=${raw}`)[key];
      const replacement = fill[key];
      if (replacement !== undefined && replacement !== templateValue) {
        written.push(key);
        return `${indent}${key}=${formatValue(replacement)}`;
      }
      return line;
    });
    return { text: lines.join('\n'), written, changed: true };
  }

  const have = parseEnvText(existing);
  const templateValues = parseEnvText(template);
  const missing = Object.keys(templateValues).filter((k) => !(k in have));
  if (missing.length === 0) return { text: existing, written: [], changed: false };

  const block = missing.map((k) => `${k}=${formatValue(fill[k] ?? templateValues[k] ?? '')}`);
  const separator = existing.endsWith('\n') ? '' : '\n';
  const header = `\n# Added by "npm run setup" on ${now.toISOString().slice(0, 10)}`;
  return {
    text: `${existing}${separator}${header}\n${block.join('\n')}\n`,
    written: missing,
    changed: true,
  };
}
