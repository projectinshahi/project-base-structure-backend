const UNIT_MS = { s: 1_000, m: 60_000, h: 3_600_000, d: 86_400_000 } as const;

export const DURATION_PATTERN = /^(\d+)([smhd])$/;

/** "15m" → 900000. Accepts s/m/h/d. Throws on anything else. */
export function parseDuration(value: string): number {
  const match = DURATION_PATTERN.exec(value);
  if (!match) throw new Error(`Invalid duration "${value}" (use e.g. 30s, 15m, 12h, 7d)`);
  const [, amount = '0', unit = 's'] = match;
  return Number(amount) * UNIT_MS[unit as keyof typeof UNIT_MS];
}
