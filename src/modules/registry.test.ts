import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { planSystemRoleGrants } from './rbac/rbac.seed.js';
import { collectPermissions, modules } from './registry.js';

function listTs(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? listTs(path) : path.endsWith('.ts') ? [path] : [];
  });
}

describe('module registry', () => {
  it('has unique module names and resource:action permission keys', () => {
    const names = modules.map((m) => m.name);
    expect(new Set(names).size).toBe(names.length);
    for (const p of collectPermissions()) expect(p.key).toMatch(/^[a-z][a-z-]*:[a-z][a-z-]*$/);
  });

  it('rejects duplicate permission keys', () => {
    const dup = { name: 'x', permissions: [{ key: 'a:b', description: '' }] };
    expect(() => collectPermissions([dup, { ...dup, name: 'y' }])).toThrow(/Duplicate permission/);
  });

  it('admin receives every permission; user only the declared defaults', () => {
    const all = collectPermissions();
    const grants = planSystemRoleGrants(all);
    expect(grants.admin).toHaveLength(all.length);
    expect(grants.user).toContain('files:upload');
    expect(grants.user).not.toContain('users:read');
  });

  it('the sample categories module is only referenced by the registry (safe to remove)', () => {
    const offenders = listTs('src')
      .filter((f) => !f.includes('/generated/') && !f.startsWith('src/modules/categories/'))
      .filter((f) => !f.endsWith('registry.ts') && !f.endsWith('registry.test.ts'))
      .filter((f) =>
        /from ['"][^'"]*modules\/categories|from ['"]\.\/categories/.test(readFileSync(f, 'utf8')),
      );
    expect(offenders).toEqual([]);
  });

  it('RBAC still works without the sample module', () => {
    const core = modules.filter((m) => m.name !== 'categories');
    const grants = planSystemRoleGrants(collectPermissions(core));
    expect(grants.admin.length).toBeGreaterThan(0);
    expect(grants.admin.some((k) => k.startsWith('categories:'))).toBe(false);
  });
});
