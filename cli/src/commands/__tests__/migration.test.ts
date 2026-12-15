import { readdirSync, readFileSync, statSync } from 'node:fs';
import { copyFile, cp, mkdtemp, rm, symlink, truncate, writeFile } from 'node:fs/promises';
import { basename, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Command } from 'commander';
import { zipSync } from 'fflate';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { registerMigrationCommand } from '../inspectMigration.js';

const CANARY = 'fixture-only-secret-canary';
const FIXTURES = fileURLToPath(
  new URL('../../../../shared/collections/postman/__fixtures__/v3/', import.meta.url)
);
const V21 = 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json';
const V20 = 'https://schema.getpostman.com/json/collection/v2.0.0/collection.json';
const ID_A = '6a1f6b0e-3a52-4c55-9d2b-1f0a3c4b5d6e';
const ID_B = '0c9e4f2a-7d1b-4e8a-b3c5-9f6d2e1a4b7c';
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
    info: { name: CANARY, schema: V21 },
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

/** A v3 collection whose Kafka consumer imports cleanly but the CLI cannot run. */
const KAFKA_ONLY = {
  $kind: 'collection',
  name: CANARY,
  items: [
    {
      $kind: 'kafka-request',
      name: CANARY,
      mode: 'consumer',
      url: ['kafka.invalid:9092'],
      topics: [{ name: 'orders' }],
    },
  ],
};

function rel(name: string): string {
  return `${basename(dir)}/${name}`;
}

/** Write `data` into the test folder; returns its path relative to the input root. */
async function put(name: string, data: unknown): Promise<string> {
  await writeFile(resolve(dir, name), typeof data === 'string' ? data : JSON.stringify(data));
  return rel(name);
}

async function inspect(...args: string[]) {
  const program = new Command().exitOverride();
  registerMigrationCommand(program);
  const stdout = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
  const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
  await program.parseAsync(['migration', 'inspect', ...args], { from: 'user' });
  const out = stdout.mock.calls.map(([value]) => String(value)).join('');
  const err = stderr.mock.calls.map(([value]) => String(value)).join('');
  vi.restoreAllMocks();
  return { out, err, code: process.exitCode };
}

function fileMap(root: string, prefix: string): Record<string, Uint8Array> {
  const out: Record<string, Uint8Array> = {};
  const walk = (at: string) => {
    for (const name of readdirSync(at)) {
      const path = join(at, name);
      if (statSync(path).isDirectory()) walk(path);
      else out[prefix + relative(root, path).split('\\').join('/')] = readFileSync(path);
    }
  };
  walk(root);
  return out;
}

describe('migration inspect', () => {
  it('identifies duplicate names without leaking script or URL and flags a possible CLI bridge', async () => {
    const input = await put('collection.json', doc(`pm.sendRequest('${CANARY}')`));
    const { out, err, code } = await inspect(input, '--strict');
    expect(JSON.parse(out)).toMatchObject({
      format: 'postman-v2',
      sourceVersion: '2.1',
      verification: 'not-verified',
      verdict: 'not-verified',
      totals: { declared: 2, requests: 2, verified: 0 },
      items: [
        { id: 'item:/0', identity: 'source-pointer', status: 'candidate' },
        { id: 'item:/1', status: 'unknown', reason: 'possible-unsupported-script-bridge' },
      ],
    });
    expect(out + err).not.toContain(CANARY);
    expect(code).toBe(2);
  });

  it('does not turn a static candidate report green in strict mode', async () => {
    const input = await put('collection.json', doc('throw new Error("never execute scripts")'));
    const { out, err, code } = await inspect(input, '--strict', '--format', 'markdown');
    expect(out).toContain('script-behavior-unknown');
    expect(out).not.toContain('never execute scripts');
    expect(err).toBe('');
    expect(code).toBe(2);
  });

  it('never treats bridge mentions in literals or a shadowed namespace as definite blockers', async () => {
    const script =
      '// pm.vault in a comment\nconst label = "pm.sendRequest"; const pm = { cookies: 1 }; pm.cookies;';
    const { out, code } = await inspect(await put('collection.json', doc(script)), '--strict');
    expect(JSON.parse(out)).toMatchObject({ verdict: 'not-verified' });
    expect(code).toBe(2);
  });

  it('keeps declared item IDs and reports Postman v2.0 as v2.0', async () => {
    const request = (path: string) => ({ method: 'GET', url: `https://example.invalid/${path}` });
    const collection = {
      info: { name: CANARY, schema: V20 },
      item: [
        { id: ID_A, name: 'a', request: request('a') },
        { id: ID_B, name: 'b', request: request('b') },
        { id: ID_B, name: 'c', request: request('c') },
        { id: CANARY, name: 'd', request: request('d') },
      ],
    };
    const { out } = await inspect(await put('collection.json', collection));
    const report = JSON.parse(out);
    expect(report).toMatchObject({ format: 'postman-v2', sourceVersion: '2.0' });
    // A repeated or non-UUID declared ID is no identity: those items keep their pointer.
    expect(report.items.map(({ id }: { id: string }) => id)).toEqual([
      `postman:${ID_A}`,
      'item:/1',
      'item:/2',
      'item:/3',
    ]);
    expect(out).not.toContain(CANARY);
  });

  it('attributes diagnostics of numbered duplicate names by identity, never by guess', async () => {
    const example = [{ name: 'saved', originalRequest: {}, body: CANARY }];
    const request = (path: string) => ({ method: 'GET', url: `https://example.invalid/${path}` });
    const collection = {
      info: { name: 'root', schema: V21 },
      item: [
        { name: 'Get user', request: request('a') },
        { name: 'Get user', request: request('b'), response: example },
        { name: 'Get user (1)', request: request('c'), response: example },
      ],
    };
    const { out, code } = await inspect(await put('collection.json', collection));
    const report = JSON.parse(out);
    const item = (id: string, reason: string) => ({
      id,
      identity: 'source-pointer',
      kind: 'request',
      status: 'unknown',
      reason,
    });
    expect(report.items).toEqual([
      item('item:/0', 'ambiguous-import-diagnostic'),
      item('item:/1', 'ambiguous-import-diagnostic'),
      { ...item('item:/2', 'import-diagnostic'), diagnostics: ['saved-responses'] },
    ]);
    expect(report.unattributedDiagnostics).toEqual([
      {
        code: 'saved-responses',
        reason: 'ambiguous-source-identity',
        candidates: ['item:/0', 'item:/1'],
      },
    ]);
    expect(report.totals).toMatchObject({ declared: 3, importDiagnostics: 2 });
    expect(out).not.toContain('Get user');
    expect(out).not.toContain(CANARY);
    expect(code).toBeUndefined();
  });

  it('reports v3 runtime skips once, with the importer reason code on the same item', async () => {
    await copyFile(join(FIXTURES, 'all-kinds.json'), resolve(dir, 'collection.json'));
    const { out, err, code } = await inspect(rel('collection.json'));
    const report = JSON.parse(out);
    expect(report.format).toBe('postman-v3');
    const ids = report.items.map(({ id }: { id: string }) => id);
    expect(new Set(ids).size).toBe(ids.length);
    const skips = report.items.filter(
      ({ reason }: { reason: string }) => reason === 'runtime-skip'
    );
    expect(report.totals.runtimeSkips).toBe(skips.length);
    expect(skips).toContainEqual(
      expect.objectContaining({
        kind: 'placeholder',
        status: 'blocked',
        diagnostics: ['unsupported-item-kind'],
      })
    );
    expect(out).not.toContain('Local MCP');
    expect(err).toBe('');
    expect(code).toBeUndefined();
  });

  it('blocks a target skip even when the import itself is clean', async () => {
    const { out, code } = await inspect(await put('collection.json', KAFKA_ONLY), '--strict');
    expect(JSON.parse(out)).toMatchObject({
      verdict: 'blocked',
      totals: { declared: 1, runtimeSkips: 1, importDiagnostics: 0 },
      items: [{ id: 'item:/0', kind: 'request', status: 'blocked', reason: 'runtime-skip' }],
    });
    expect(out).not.toContain(CANARY);
    expect(code).toBe(1);
  });

  it('keeps an explicit exclusion visible and in the denominator', async () => {
    const collection = {
      ...KAFKA_ONLY,
      items: [
        ...KAFKA_ONLY.items,
        { $kind: 'http-request', name: 'ok', url: 'https://example.invalid/', method: 'GET' },
      ],
    };
    const input = await put('collection.json', collection);
    const exclusions = await put('exclusions.json', {
      exclusions: [{ id: 'item:/0', explanation: 'Kafka | covered elsewhere', approver: 'owner' }],
    });
    const json = await inspect(input, '--exclusions', exclusions, '--strict');
    expect(JSON.parse(json.out)).toMatchObject({
      verdict: 'not-verified',
      verificationReason: 'baseline-not-run',
      totals: { declared: 2, excluded: 1, eligible: 1, verified: 0 },
      items: [
        {
          id: 'item:/0',
          status: 'blocked',
          exclusion: { explanation: 'Kafka | covered elsewhere', approver: 'owner' },
        },
        { id: 'item:/1', status: 'candidate' },
      ],
    });
    expect(json.code).toBe(2);
    const markdown = await inspect(input, '--exclusions', exclusions, '--format', 'markdown');
    expect(markdown.out).toContain('excluded by owner: Kafka \\| covered elsewhere');
    expect(markdown.out).toContain('Declared: 2 · Excluded: 1 · Eligible: 1 · Verified: 0');
  });

  it('never passes a zero verifiable denominator', async () => {
    const input = await put('collection.json', KAFKA_ONLY);
    const exclusions = await put('exclusions.json', {
      exclusions: [{ id: 'item:/0', explanation: 'not in pilot scope', approver: 'owner' }],
    });
    const { out, code } = await inspect(input, '--exclusions', exclusions, '--strict');
    expect(JSON.parse(out)).toMatchObject({
      verdict: 'not-verified',
      verificationReason: 'no-eligible-items',
      totals: { declared: 1, excluded: 1, eligible: 0, verified: 0 },
    });
    expect(code).toBe(2);
  });

  it('reports an empty collection as not verified', async () => {
    const input = await put('collection.json', { info: { name: CANARY, schema: V21 }, item: [] });
    const { out, code } = await inspect(input, '--strict');
    expect(JSON.parse(out)).toMatchObject({
      verdict: 'not-verified',
      verificationReason: 'no-eligible-items',
      totals: { declared: 0, eligible: 0, verified: 0 },
      items: [],
    });
    expect(code).toBe(2);
  });

  it('refuses an exclusion for an item the report does not list', async () => {
    const input = await put('collection.json', KAFKA_ONLY);
    const exclusions = await put('exclusions.json', {
      exclusions: [{ id: 'item:/7', explanation: 'typo', approver: 'owner' }],
    });
    const { out, err, code } = await inspect(input, '--exclusions', exclusions, '--strict');
    expect(JSON.parse(out)).toEqual({
      schemaVersion: 1,
      target: 'cli',
      verdict: 'invalid-input',
      error: { input: 'exclusions', code: 'invalid-exclusions' },
    });
    expect(err).toContain('invalid-exclusions');
    expect(code).toBe(3);
  });

  it('inspects a v3 folder and the same tree as a zip archive', async () => {
    const nested = join(FIXTURES, 'nested');
    await cp(nested, resolve(dir, 'nested'), { recursive: true });
    await writeFile(resolve(dir, 'nested.zip'), zipSync(fileMap(nested, 'nested/')));
    const folder = await inspect(rel('nested'));
    const zip = await inspect(rel('nested.zip'));
    const report = JSON.parse(folder.out);
    expect(report).toMatchObject({ format: 'postman-v3', totals: { declared: 2, requests: 2 } });
    expect(JSON.parse(zip.out)).toMatchObject({ format: 'postman-v3', totals: report.totals });
    for (const { id } of report.items) expect(id).toMatch(/^item:\//);
    expect(folder.out).not.toContain('Deep request');
    expect(folder.out).not.toContain('example.com');
    expect(folder.code).toBeUndefined();
    expect(zip.code).toBeUndefined();
  });

  it('accepts a colon inside a relative file name', async () => {
    if (process.platform === 'win32') return;
    const { out, code } = await inspect(await put('v2:export.json', doc()));
    expect(JSON.parse(out)).toMatchObject({ totals: { requests: 2 } });
    expect(code).toBeUndefined();
  });

  it.each([
    ['an absolute path', () => resolve(dir, 'collection.json')],
    ['a path outside the input root', () => `../${basename(dir)}-outside.json`],
    ['a remote source', () => 'https://example.invalid/collection.json'],
    ['a drive-letter path', () => 'C:collection.json'],
  ])('refuses %s with an input error, not a migration verdict', async (_label, source) => {
    await put('collection.json', doc());
    const { out, err, code } = await inspect(source(), '--strict');
    expect(JSON.parse(out)).toMatchObject({
      verdict: 'invalid-input',
      error: { input: 'source', code: 'path-refused' },
    });
    expect(out + err).not.toContain(dir);
    expect(code).toBe(3);
  });

  it('refuses corrupt JSON with its own exit code', async () => {
    const input = await put('collection.json', `{"info": "${CANARY}`);
    const { out, err, code } = await inspect(input, '--strict', '--format', 'markdown');
    expect(out).toContain('Verdict: invalid-input · Input: source · Reason: corrupt-input');
    expect(out + err).not.toContain(CANARY);
    expect(code).toBe(3);
  });

  it('refuses an oversized regular file without disclosing its contents or path', async () => {
    const file = resolve(dir, 'oversize.json');
    await writeFile(file, CANARY);
    await truncate(file, 256 * 1024 * 1024);
    const { out, err, code } = await inspect(rel('oversize.json'), '--strict');
    expect(JSON.parse(out)).toMatchObject({ error: { code: 'limit-exceeded' } });
    expect(out + err).not.toContain(CANARY);
    expect(out + err).not.toContain(dir);
    expect(code).toBe(3);
  });

  it('refuses a symlink without disclosing its destination', async () => {
    await put('collection.json', doc());
    await symlink(resolve(dir, 'collection.json'), resolve(dir, 'alias.json'));
    const { out, err, code } = await inspect(rel('alias.json'));
    expect(JSON.parse(out)).toMatchObject({ error: { code: 'symlink-refused' } });
    expect(err).toContain('symlink-refused');
    expect(out + err).not.toContain(dir);
    expect(code).toBe(3);
  });
});
