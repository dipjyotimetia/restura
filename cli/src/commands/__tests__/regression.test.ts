import { createHash, createHash } from 'node:crypto';
import { mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { HTTP_REGRESSION_MAX_BYTES } from '@shared/regression/http-case';
import { canonicalJourneyObservation } from '@shared/regression/journey-case';
import { Command } from 'commander';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { registerRegressionCommand, verifyOfflineCase } from '../regression.js';

const fixture = (name: string) =>
  fileURLToPath(new URL(`./fixtures/regression/${name}`, import.meta.url));

let scratch: string;
beforeEach(async () => {
  scratch = await mkdtemp(join(await realpath(tmpdir()), 'restura-regression-'));
});
afterEach(async () => {
  vi.restoreAllMocks();
  await rm(scratch, { recursive: true, force: true });
});

describe('regression verify', () => {
  it('can load the checked-in HTTP, Kafka and SSE journey example', async () => {
    expect(await verifyOfflineCase(fixture('journey.json'))).toMatchObject({
      verdict: 'pass',
      kind: 'journey',
      failedSources: [],
    });
  });

  it.each([
    ['demo-run', true, 'pass', 0],
    ['demo-other', true, 'assertion-failed', 1],
    ['demo-run', false, 'not-verified', 2],
  ])(
    'verifies synthetic journey case: %s, complete=%s',
    async (correlation, complete, verdict, exitCode) => {
      const expected = { offset: 0, correlation: 'demo-run' };
      const observation = {
        correlation: 'demo-run',
        windows: {
          http: { complete: true, observations: [expected] },
          kafka: { complete, observations: [{ offset: 2, correlation }] },
          sse: { complete: true, observations: [expected] },
        },
      };
      const observationDigest = createHash('sha256')
        .update(canonicalJourneyObservation(observation))
        .digest('hex');
      const target = join(scratch, 'journey.json');
      await writeFile(
        target,
        JSON.stringify({
          schemaVersion: 1,
          kind: 'journey',
          caseId: 'demo-case',
          revision: 1,
          observationDigest,
          observation,
        })
      );
      const program = new Command();
      registerRegressionCommand(program);
      const output = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
      const priorExitCode = process.exitCode;
      try {
        await program.parseAsync(['regression', 'verify', target], { from: 'user' });
        const raw = String(output.mock.calls[0]?.[0]);
        expect(JSON.parse(raw)).toMatchObject({ mode: 'offline-fixture', verdict });
        expect(process.exitCode).toBe(exitCode);
        expect(raw).not.toMatch(/demo-run|demo-other|"observations"/);
      } finally {
        process.exitCode = priorExitCode;
      }
    }
  );

  it.each([
    ['broken.json', 'assertion-failed', 1],
    ['corrected.json', 'pass', 0],
    ['missing.json', 'not-verified', 2],
  ])('reports %s as %s, with exit %i and no captured values', async (file, verdict, exitCode) => {
    const program = new Command();
    registerRegressionCommand(program);
    const output = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    const priorExitCode = process.exitCode;
    try {
      await program.parseAsync(['regression', 'verify', fixture(file)], { from: 'user' });
      expect(process.exitCode).toBe(exitCode);
      expect(output).toHaveBeenCalledTimes(1);
      const line = String(output.mock.calls[0]?.[0]);
      expect(JSON.parse(line)).toMatchObject({
        schemaVersion: 1,
        mode: 'offline-fixture',
        executionId: expect.any(String),
        verdict,
      });
      expect(line).not.toMatch(/pending|ready|response-status|order-state|missing\.json/);
    } finally {
      process.exitCode = priorExitCode;
    }
  });

  it('does not accept a modified observation whose digest came from the broken fixture', async () => {
    const raw = await readFile(fixture('broken.json'), 'utf8');
    const target = join(scratch, 'modified.json');
    await writeFile(target, raw.replace('"pending"', '"ready"'));
    expect(await verifyOfflineCase(target)).toEqual({
      verdict: 'not-verified',
      reason: 'digest-mismatch',
    });
  });

  it('binds the report to the checked expectations independently of the observation', async () => {
    const original = await verifyOfflineCase(fixture('broken.json'));
    const raw = await readFile(fixture('broken.json'), 'utf8');
    const target = join(scratch, 'changed-expectation.json');
    await writeFile(target, raw.replace('"equals": "ready"', '"equals": "pending"'));
    const changed = await verifyOfflineCase(target);
    expect(original.verdict).toBe('assertion-failed');
    expect(changed.verdict).toBe('pass');
    if (original.verdict === 'not-verified' || changed.verdict === 'not-verified') {
      throw new Error('both valid cases must carry evidence digests');
    }
    expect(changed.observationDigest).toBe(original.observationDigest);
    expect(changed.assertionDigest).not.toBe(original.assertionDigest);
  });

  it.each([
    ['9007199254740992', '9007199254740993'],
    ['9007199254740990', '9007199254740990.1'],
    ['1', '1e0'],
    ['0', '-0'],
  ])(
    'does not greenlight distinct or unsupported numeric tokens %s and %s',
    async (seen, expected) => {
      const observation = { selections: [{ id: 'value', kind: 'json', value: Number(seen) }] };
      const digest = createHash('sha256').update(JSON.stringify(observation)).digest('hex');
      const target = join(scratch, 'number-case.json');
      // Handwrite the literals: JS serialization would round before the CLI can inspect them.
      await writeFile(
        target,
        `{"schemaVersion":1,"caseId":"synthetic-number","revision":1,"collectionId":"example","requestId":"read","observation":{"selections":[{"id":"value","kind":"json","value":${seen}}]},"observationDigest":"${digest}","assertions":[{"selectionId":"value","equals":${expected}}]}`
      );
      expect(await verifyOfflineCase(target)).toEqual({
        verdict: 'not-verified',
        reason: 'invalid-number',
      });
    }
  );

  it('refuses malformed and unbounded input without quoting it', async () => {
    const target = join(scratch, 'bad.json');
    await writeFile(target, '{"secret-canary":');
    expect(await verifyOfflineCase(target)).toEqual({
      verdict: 'not-verified',
      reason: 'invalid-json',
    });
    await writeFile(target, Buffer.alloc(HTTP_REGRESSION_MAX_BYTES + 1));
    expect(await verifyOfflineCase(target)).toEqual({
      verdict: 'not-verified',
      reason: 'oversize-case',
    });
  });

  it.each([
    'https://example.org/case.json',
    'file:/tmp/case.json',
    '\\\\host\\share\\case.json',
    '-',
  ])('refuses non-local path %s', async (path) => {
    expect(await verifyOfflineCase(path)).toEqual({
      verdict: 'not-verified',
      reason: 'local-file-required',
    });
  });

  it('rejects symbolic path aliases', async () => {
    const target = fixture('corrected.json');
    const direct = join(scratch, 'linked-case.json');
    const alias = join(scratch, 'linked-directory');
    const directory = fileURLToPath(new URL('./fixtures/regression/', import.meta.url));
    await symlink(directory, alias, process.platform === 'win32' ? 'junction' : 'dir');
    const paths = [join(alias, 'corrected.json')];
    // Windows file symlinks can require elevated privileges; the junction above
    // exercises ancestor alias rejection without that privilege.
    if (process.platform !== 'win32') {
      await symlink(target, direct);
      paths.push(direct);
    }
    for (const path of paths) {
      expect(await verifyOfflineCase(path)).toEqual({
        verdict: 'not-verified',
        reason: 'local-file-required',
      });
    }
  });

  it('refuses directories before reading contents', async () => {
    expect(await verifyOfflineCase(scratch)).toEqual({
      verdict: 'not-verified',
      reason: 'local-file-required',
    });
  });
});
