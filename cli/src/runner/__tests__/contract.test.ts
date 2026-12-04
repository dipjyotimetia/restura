import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  CONTRACT_FIXTURE_CONFORMING,
  CONTRACT_FIXTURE_SPEC,
  CONTRACT_FIXTURE_VIOLATING,
  CONTRACT_FIXTURE_VIOLATION_PATHS,
} from '@shared/contracts/fixtures';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { JsonReporter } from '../../reporters/json';
import { renderJUnitXml } from '../../reporters/junit';
import type { Reporter, RunResult } from '../../reporters/types';
import { loadCliContract } from '../contract';
import { runCollection } from '../runner';

let server: Server;
let baseUrl: string;

beforeAll(async () => {
  server = createServer((req: IncomingMessage, res: ServerResponse) => {
    // /users/42 violates the fixture spec; /users/7 conforms to it.
    const reply = req.url?.endsWith('/7')
      ? CONTRACT_FIXTURE_CONFORMING
      : CONTRACT_FIXTURE_VIOLATING;
    res.statusCode = reply.status;
    for (const [name, value] of Object.entries(reply.headers)) res.setHeader(name, value);
    res.end(reply.body);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) =>
    server.close((err) => (err ? reject(err) : resolve()))
  );
});

class NoopReporter implements Reporter {
  onEnd(): void {}
}

const RUN_OPTS = { envVars: {}, bail: false, timeoutMs: 5000, allowLocalhost: true } as const;

/** A bundled OpenCollection with two requests and the given `x-restura-contract` source. */
function makeCollection(contractSource: Record<string, unknown> | undefined): string {
  const dir = mkdtempSync(join(tmpdir(), 'restura-contract-'));
  const extensions = contractSource
    ? `extensions:\n  x-restura-contract: ${JSON.stringify(contractSource)}\n`
    : '';
  const item = (name: string, id: number) => `  - info:
      type: http
      name: ${name}
      seq: ${id}
    http:
      method: GET
      url: ${baseUrl}/users/${id === 1 ? 42 : 7}
`;
  writeFileSync(
    join(dir, 'collection.yaml'),
    `opencollection: "1.0.0"
info:
  name: Contract
  version: "0.1.0"
bundled: true
${extensions}items:
${item('Violating', 1)}${item('Conforming', 2)}`
  );
  return join(dir, 'collection.yaml');
}

const byName = (result: RunResult, name: string) =>
  result.requests.find((r) => r.request.request.name === name)!;

describe('runCollection — contract validation', () => {
  it('fails a violating response with the fixture paths and passes a conforming one', async () => {
    const file = makeCollection({ source: 'inline', inline: CONTRACT_FIXTURE_SPEC });
    const result = await runCollection(file, RUN_OPTS, new NoopReporter());

    const bad = byName(result, 'Violating');
    expect(bad.contract?.status).toBe('fail');
    expect(bad.contract?.violations.map((v) => v.path).sort()).toEqual(
      CONTRACT_FIXTURE_VIOLATION_PATHS
    );
    expect(bad.passed).toBe(false);
    expect(bad.assertions?.some((a) => a.name === 'Contract: getUser' && !a.passed)).toBe(true);

    const good = byName(result, 'Conforming');
    expect(good.contract).toMatchObject({ status: 'pass', violations: [] });
    expect(good.passed).toBe(true);
    expect(result.summary).toMatchObject({ total: 2, passed: 1, failed: 1 });
  });

  it('reports violations in the JSON reporter and as a JUnit failure', async () => {
    const file = makeCollection({ source: 'inline', inline: CONTRACT_FIXTURE_SPEC });
    const out = join(mkdtempSync(join(tmpdir(), 'restura-contract-out-')), 'run.json');
    const result = await runCollection(file, RUN_OPTS, new JsonReporter(out));

    const json = JSON.parse(readFileSync(out, 'utf-8')) as RunResult;
    expect(json.requests[0]?.contract?.violations.map((v) => v.path).sort()).toEqual(
      CONTRACT_FIXTURE_VIOLATION_PATHS
    );
    const xml = renderJUnitXml(result);
    expect(xml).toContain('<failure message="4 contract violation(s)">');
    expect(xml).toContain('/id:');
  });

  it('loads a spec file relative to the collection', async () => {
    const file = makeCollection({ source: 'file', filePath: 'openapi.yaml' });
    writeFileSync(join(file, '..', 'openapi.yaml'), CONTRACT_FIXTURE_SPEC);
    const result = await runCollection(file, RUN_OPTS, new NoopReporter());
    expect(byName(result, 'Violating').contract?.status).toBe('fail');
    expect(byName(result, 'Conforming').contract?.status).toBe('pass');
  });

  it('does nothing with --no-contract or when no spec is attached', async () => {
    const withSpec = makeCollection({ source: 'inline', inline: CONTRACT_FIXTURE_SPEC });
    const off = await runCollection(withSpec, { ...RUN_OPTS, contract: false }, new NoopReporter());
    expect(off.requests.every((r) => r.contract === undefined && r.passed)).toBe(true);

    const none = await runCollection(makeCollection(undefined), RUN_OPTS, new NoopReporter());
    expect(none.requests.every((r) => r.contract === undefined && r.passed)).toBe(true);
  });

  it('refuses the run when the attached spec cannot be read', async () => {
    const file = makeCollection({ source: 'file', filePath: 'missing.yaml' });
    await expect(runCollection(file, RUN_OPTS, new NoopReporter())).rejects.toThrow(
      /contract spec: cannot read/
    );
  });
});

describe('loadCliContract — spec path containment', () => {
  const warn = () => {};

  it('refuses an absolute spec path', async () => {
    const file = makeCollection(undefined);
    await expect(
      loadCliContract({ source: 'file', filePath: '/etc/hostname' } as never, file, warn)
    ).rejects.toThrow(/must be relative/);
  });

  it('refuses a path that escapes the collection directory', async () => {
    const file = makeCollection(undefined);
    const outside = mkdtempSync(join(tmpdir(), 'restura-outside-'));
    writeFileSync(join(outside, 'spec.yaml'), CONTRACT_FIXTURE_SPEC);
    await expect(
      loadCliContract(
        { source: 'file', filePath: `../${outside.split('/').pop()}/spec.yaml` } as never,
        file,
        warn
      )
    ).rejects.toThrow(/stay inside/);
  });

  it('loads a spec inside the collection directory', async () => {
    const file = makeCollection(undefined);
    writeFileSync(join(file, '..', 'openapi.yaml'), CONTRACT_FIXTURE_SPEC);
    const loaded = await loadCliContract(
      { source: 'file', filePath: 'openapi.yaml' } as never,
      file,
      warn
    );
    expect(loaded?.contract.spec).toBeDefined();
  });

  it('does not echo file content when the file is not a spec', async () => {
    const file = makeCollection(undefined);
    writeFileSync(
      join(file, '..', 'creds.yaml'),
      '[default]\naws_access_key_id = AKIAFAKEFAKEFAKEFAKE\naws_secret_access_key = s3cr3tvalue: x: y\n'
    );
    const err = await loadCliContract(
      { source: 'file', filePath: 'creds.yaml' } as never,
      file,
      warn
    ).catch((e: Error) => e);
    expect(err).toBeInstanceOf(Error);
    expect(String((err as Error).message)).not.toMatch(/AKIAFAKE|s3cr3t/);
  });
});
