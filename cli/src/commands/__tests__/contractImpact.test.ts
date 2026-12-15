import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { IMPACT_ANALYZER, IMPACT_MAX_BYTES } from '@shared/contracts/impact';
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
      schemaVersion: 2,
      analyzer: IMPACT_ANALYZER,
      base,
      head,
      status: 'evaluated',
      summary: {
        impacting: 1,
        docsOnly: 0,
        unknown: 0,
        mapped: 1,
        unmapped: 0,
        ambiguous: 0,
        staleMappings: 0,
      },
      findings: [
        {
          operation: 'GET /orders',
          operationId: 'readOrders',
          pointer: '#/paths/~1orders/get',
          change: 'added',
          impact: 'non-breaking',
          coverage: 'mapped-not-run',
          mappingSource: 'operationId',
          caseIds: ['orders-smoke'],
        },
      ],
      staleMappings: [],
    });
  });

  it('renders Markdown with distinct advisory status, operation and mapping columns', async () => {
    const result = await run({ format: 'markdown' });
    expect(result).toMatchObject({ exit: 0, stderr: '' });
    expect(result.stdout).toContain('OpenAPI contract impact (advisory)');
    expect(result.stdout).toContain(
      `Analyzer: ${IMPACT_ANALYZER.name} v${IMPACT_ANALYZER.version}`
    );
    expect(result.stdout).toContain('Coverage: 1 mapped-not-run, 0 unmapped, 0 ambiguous');
    expect(result.stdout).toContain(
      '| GET /orders | added | non-breaking | mapped-not-run | orders-smoke |  |  |'
    );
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
      expect(JSON.parse(result.stdout)).toMatchObject({
        schemaVersion: 2,
        base,
        head,
        status: 'not-verified',
        reason: 'unreadable-input',
        findings: [],
        staleMappings: [],
      });
      expect(result.stdout).not.toContain(input);
    }
  );
});

describe('restura contract-impact coverage and comparison contract', () => {
  const spec = (paths: Record<string, unknown>, root: Record<string, unknown> = {}) =>
    JSON.stringify({ openapi: '3.1.0', paths, ...root });
  const write = (name: string, text: string) => writeFile(`${dir}/${name}`, text);

  it('exits 0 for equal inputs that share root servers, security and webhooks', async () => {
    const same = spec(
      { '/orders': { get: { operationId: 'readOrders', responses: { 200: {} } } } },
      {
        servers: [{ url: 'https://api.example.test' }],
        security: [{ key: [] }],
        components: { securitySchemes: { key: { type: 'apiKey', in: 'header', name: 'k' } } },
        webhooks: { shipped: { post: { responses: { 200: {} } } } },
      }
    );
    await Promise.all([write('before.yaml', same), write('after.json', same)]);
    const result = await run();
    expect(result).toMatchObject({ exit: 0, stderr: '' });
    expect(JSON.parse(result.stdout)).toMatchObject({ status: 'evaluated', findings: [] });
  });

  it('exits 1 and lists the gap when a changed operation is unmapped or a key is stale', async () => {
    await write('cases.json', '{"listOrders":["orders-smoke"]}');
    const result = await run({ format: 'markdown' });
    expect(result).toMatchObject({ exit: 1, stderr: '' });
    expect(result.stdout).toContain('Coverage: 0 mapped-not-run, 1 unmapped, 0 ambiguous');
    expect(result.stdout).toContain('| GET /orders | added | non-breaking | unmapped |');
    expect(result.stdout).toContain('Stale mapping keys: listOrders');
  });

  it('exits 2 on duplicate coverage map keys instead of keeping the last one', async () => {
    await write('cases.json', '{"readOrders":["orders-smoke"],"readOrders":["other"]}');
    const result = await run();
    expect(result).toMatchObject({ exit: 2, stderr: '' });
    expect(JSON.parse(result.stdout)).toMatchObject({
      status: 'not-verified',
      reason: 'duplicate-mapping-key',
      findings: [],
    });
  });

  it('maps by method and normalised path and keeps docs-only edits out of the gaps', async () => {
    const users = (name: string, description: string) =>
      spec({
        [`/users/{${name}}`]: {
          get: {
            parameters: [{ name, in: 'path', required: true }],
            responses: { 200: { description } },
          },
        },
      });
    await Promise.all([
      write('before.yaml', users('id', 'old')),
      write('after.json', users('userId', 'new')),
      write('cases.json', '{"GET /users/{id}":["users-read"]}'),
    ]);
    const result = await run();
    expect(result).toMatchObject({ exit: 0, stderr: '' });
    expect(JSON.parse(result.stdout)).toMatchObject({
      status: 'evaluated',
      summary: { impacting: 0, docsOnly: 1, unmapped: 0, staleMappings: 0 },
      findings: [
        {
          operation: 'GET /users/{userId}',
          impact: 'docs-only',
          changes: [{ pointer: '/responses/200/description', impact: 'docs-only' }],
          mappingSource: 'method-path',
          caseIds: ['users-read'],
        },
      ],
    });
  });
});
