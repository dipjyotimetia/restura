import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { IMPACT_MAX_BYTES } from '@shared/contracts/impact';
import { Command } from 'commander';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { registerContractImpactCommand } from '../contractImpact';

const base = 'a'.repeat(40);
const head = 'b'.repeat(40);
const before = 'openapi: 3.1.0\npaths: {}\n';
const after = JSON.stringify({
  openapi: '3.1.0',
  paths: { '/orders': { get: { operationId: 'readOrders', responses: { 200: {} } } } },
});
let dir: string;
let originalExit: typeof process.exitCode;

beforeEach(async () => {
  originalExit = process.exitCode;
  process.exitCode = undefined;
  dir = await mkdtemp('contract-impact-test-');
  await Promise.all([
    writeFile(`${dir}/before.yaml`, before),
    writeFile(`${dir}/after.json`, after),
    writeFile(`${dir}/cases.json`, '{"readOrders":["orders-smoke"]}'),
  ]);
});

afterEach(async () => {
  process.exitCode = originalExit;
  vi.restoreAllMocks();
  await rm(dir, { recursive: true, force: true });
});

async function run({
  input = `${dir}/after.json`,
  format,
  baseSha = base,
  headSha = head,
}: {
  input?: string;
  format?: string;
  baseSha?: string;
  headSha?: string;
} = {}) {
  const stdout = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
  const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
  const program = new Command();
  registerContractImpactCommand(program);
  await program.parseAsync(
    [
      'contract-impact',
      '--before',
      `${dir}/before.yaml`,
      '--after',
      input,
      '--map',
      `${dir}/cases.json`,
      '--base',
      baseSha,
      '--head',
      headSha,
      ...(format ? ['--format', format] : []),
    ],
    { from: 'user' }
  );
  return {
    stdout: stdout.mock.calls.map(([value]) => value).join(''),
    stderr: stderr.mock.calls.map(([value]) => value).join(''),
    exit: process.exitCode ?? 0,
  };
}

describe('restura contract-impact', () => {
  it('reports evaluated YAML-to-JSON changes without claiming the mapped case ran', async () => {
    const result = await run();
    expect(result).toMatchObject({ exit: 0, stderr: '' });
    expect(JSON.parse(result.stdout)).toEqual({
      schemaVersion: 1,
      base,
      head,
      status: 'evaluated',
      findings: [
        {
          operation: 'GET /orders',
          change: 'added',
          coverage: 'mapped-not-run',
          caseIds: ['orders-smoke'],
        },
      ],
    });
  });

  it('renders Markdown with distinct advisory status, operation and mapping columns', async () => {
    const result = await run({ format: 'markdown' });
    expect(result).toMatchObject({ exit: 0, stderr: '' });
    expect(result.stdout).toContain('OpenAPI contract impact (advisory)');
    expect(result.stdout).toContain('| GET /orders | added | mapped-not-run | orders-smoke |  |');
  });

  it('exits 2 when a document is valid YAML but its OpenAPI version is unsupported', async () => {
    await writeFile(`${dir}/after.json`, 'openapi: 2.0.0\npaths: {}\n');
    const result = await run({ format: 'markdown' });
    expect(result).toMatchObject({ exit: 2, stderr: '' });
    expect(result.stdout).toContain('Status: not-verified (unsupported-version)');
  });

  it.each([
    [{ format: 'xml' }, 'expected json or markdown format'],
    [{ baseSha: 'a' }, 'expected full Git SHAs'],
    [{ headSha: 'b' }, 'expected full Git SHAs'],
  ])('rejects invalid arguments before reporting: %j', async (options, diagnostic) => {
    const result = await run(options);
    expect(result).toMatchObject({ exit: 2, stdout: '' });
    expect(result.stderr).toContain(diagnostic);
  });

  it.each(['absolute', 'directory', 'oversized', 'invalid UTF-8', 'missing'])(
    'reports unreadable input without echoing its path or contents: %s',
    async (scenario) => {
      const badFile = `${dir}/after.json`;
      const input =
        scenario === 'absolute'
          ? resolve(badFile)
          : scenario === 'directory'
            ? dir
            : scenario === 'missing'
              ? `${dir}/does-not-exist.json`
              : badFile;
      if (scenario === 'oversized') await writeFile(badFile, ' '.repeat(IMPACT_MAX_BYTES + 1));
      if (scenario === 'invalid UTF-8') await writeFile(badFile, Buffer.from([0xff]));
      const result = await run({ input });
      expect(result).toMatchObject({ exit: 2, stderr: '' });
      expect(JSON.parse(result.stdout)).toEqual({
        schemaVersion: 1,
        base,
        head,
        status: 'not-verified',
        findings: [],
      });
      expect(result.stdout).not.toContain(input);
    }
  );
});
