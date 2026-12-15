import { copyFile, mkdtemp, rm, symlink, truncate, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { Command } from 'commander';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { registerMigrationCommand } from '../inspectMigration.js';

const CANARY = 'fixture-only-secret-canary';
let dir = '';
const exit = process.exitCode;

beforeEach(async () => {
  dir = await mkdtemp(resolve(process.cwd(), '.migration-test-'));
  process.exitCode = undefined;
});

afterEach(async () => {
  process.exitCode = exit;
  vi.restoreAllMocks();
  await rm(dir, { recursive: true, force: true });
});

function doc(script?: string) {
  return {
    info: {
      name: CANARY,
      schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json',
    },
    item: [
      { name: CANARY, request: { method: 'GET', url: `https://example.invalid/${CANARY}` } },
      {
        name: CANARY,
        request: { method: 'GET', url: 'https://example.invalid/duplicate' },
        ...(script ? { event: [{ listen: 'test', script: { exec: [script] } }] } : {}),
      },
    ],
  };
}

async function inspect(...args: string[]) {
  const program = new Command().exitOverride();
  registerMigrationCommand(program);
  const stdout = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
  const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
  await program.parseAsync(['migration', 'inspect', ...args], { from: 'user' });
  return {
    out: stdout.mock.calls.map(([value]) => String(value)).join(''),
    err: stderr.mock.calls.map(([value]) => String(value)).join(''),
  };
}

describe('migration inspect', () => {
  it('identifies duplicate names without leaking script or URL and flags a possible CLI bridge', async () => {
    await writeFile(
      resolve(dir, 'collection.json'),
      JSON.stringify(doc(`pm.sendRequest('${CANARY}')`))
    );
    const input = `${dir.split('/').at(-1)}/collection.json`;
    const { out, err } = await inspect(input, '--strict');
    expect(JSON.parse(out)).toMatchObject({
      verification: 'not-verified',
      verdict: 'not-verified',
      totals: { requests: 2, verified: 0 },
      items: [
        { id: 'request:1', status: 'candidate' },
        { id: 'request:2', status: 'unknown', reason: 'possible-unsupported-script-bridge' },
      ],
    });
    expect(out + err).not.toContain(CANARY);
    expect(process.exitCode).toBe(2);
  });

  it('does not turn a static candidate report green in strict mode', async () => {
    await writeFile(
      resolve(dir, 'collection.json'),
      JSON.stringify(doc('throw new Error("never execute scripts")'))
    );
    const input = `${dir.split('/').at(-1)}/collection.json`;
    const { out, err } = await inspect(input, '--strict', '--format', 'markdown');
    expect(out).toContain('script-behavior-unknown');
    expect(out).not.toContain('never execute scripts');
    expect(err).toBe('');
    expect(process.exitCode).toBe(2);
  });

  it('never treats bridge mentions in literals or a shadowed namespace as definite blockers', async () => {
    const script =
      '// pm.vault in a comment\nconst label = "pm.sendRequest"; const pm = { cookies: 1 }; pm.cookies;';
    await writeFile(resolve(dir, 'collection.json'), JSON.stringify(doc(script)));
    const { out } = await inspect(`${dir.split('/').at(-1)}/collection.json`, '--strict');
    expect(JSON.parse(out)).toMatchObject({ verdict: 'not-verified' });
    expect(process.exitCode).toBe(2);
  });

  it('reports v3 runtime skips separately from import diagnostics without leaking names', async () => {
    await copyFile(
      new URL(
        '../../../../shared/collections/postman/__fixtures__/v3/all-kinds.json',
        import.meta.url
      ),
      resolve(dir, 'collection.json')
    );
    const { out, err } = await inspect(`${dir.split('/').at(-1)}/collection.json`);
    const report = JSON.parse(out);
    expect(report.format).toBe('postman-v3');
    expect(report.totals.runtimeSkips).toBeGreaterThan(0);
    expect(report.items).toContainEqual(expect.objectContaining({ reason: 'runtime-skip' }));
    expect(out).not.toContain('Local MCP');
    expect(err).toBe('');
    expect(process.exitCode).toBeUndefined();
  });

  it('refuses an oversized regular file without disclosing its contents or path', async () => {
    const file = resolve(dir, 'oversize.json');
    await writeFile(file, CANARY);
    await truncate(file, 256 * 1024 * 1024);
    const { out, err } = await inspect(`${dir.split('/').at(-1)}/oversize.json`);
    expect(out).toBe('');
    expect(err).not.toContain(CANARY);
    expect(err).not.toContain(dir);
    expect(process.exitCode).toBe(2);
  });

  it('refuses a symlink without disclosing its destination', async () => {
    await writeFile(resolve(dir, 'collection.json'), JSON.stringify(doc()));
    await symlink(resolve(dir, 'collection.json'), resolve(dir, 'alias.json'));
    const { out, err } = await inspect(`${dir.split('/').at(-1)}/alias.json`);
    expect(out).toBe('');
    expect(err).toContain('without symlinks');
    expect(err).not.toContain(dir);
    expect(process.exitCode).toBe(2);
  });
});
