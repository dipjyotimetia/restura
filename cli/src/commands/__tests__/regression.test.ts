import { createHash } from 'node:crypto';
import { mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { HTTP_REGRESSION_MAX_BYTES } from '@shared/regression/http-case';
import { Command } from 'commander';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { registerRegressionCommand, verifyOfflineCase } from '../regression.js';

const fixture = (name: string) =>
  fileURLToPath(new URL(`./fixtures/regression/${name}`, import.meta.url));

type JourneyDoc = {
  schemaVersion: number;
  observation: {
    sources: Array<{
      gap?: string;
      observations: Array<{ offset: number; correlation: string | null }>;
    }>;
  };
  assertions: Array<{ sourceId: string; count: string }>;
};

let scratch: string;
beforeEach(async () => {
  scratch = await mkdtemp(join(await realpath(tmpdir()), 'restura-regression-'));
});
afterEach(async () => {
  vi.restoreAllMocks();
  await rm(scratch, { recursive: true, force: true });
});

describe('regression verify', () => {
  it.each([
    ['journey.json', 'pass', 0, ['pass', 'pass', 'pass']],
    ['journey-wrong-correlation.json', 'assertion-failed', 1, ['pass', 'missing', 'pass']],
    ['journey-duplicate.json', 'assertion-failed', 1, ['pass', 'duplicate', 'pass']],
    ['journey-missing.json', 'assertion-failed', 1, ['pass', 'pass', 'missing']],
    ['journey-capture-gap.json', 'not-verified', 2, ['pass', 'pass', 'reconnected']],
  ])(
    'verifies the guided journey sample %s as %s (exit %i)',
    async (file, verdict, exitCode, outcomes) => {
      const program = new Command();
      registerRegressionCommand(program);
      const output = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
      const priorExitCode = process.exitCode;
      try {
        await program.parseAsync(['regression', 'verify', fixture(file)], { from: 'user' });
        expect(process.exitCode).toBe(exitCode);
        const raw = String(output.mock.calls[0]?.[0]);
        const report = JSON.parse(raw);
        expect(report).toMatchObject({ mode: 'offline-fixture', kind: 'journey', verdict });
        expect(
          report.assertions.map((result: { verdict: string; reason: string }) =>
            result.verdict === 'pass' ? 'pass' : result.reason
          )
        ).toEqual(outcomes);
        // Source IDs only: no correlation values, selectors or observations.
        expect(raw).not.toMatch(
          /demo-transfer-[0-9]|correlationId|x-correlation-id|"observations"/
        );
      } finally {
        process.exitCode = priorExitCode;
      }
    }
  );

  it('gives the same verdict and digest when observations are out of order', async () => {
    const raw = JSON.parse(await readFile(fixture('journey.json'), 'utf8'));
    raw.observation.sources[1].observations.reverse();
    const target = join(scratch, 'reordered.json');
    await writeFile(target, JSON.stringify(raw));
    const reordered = await verifyOfflineCase(target);
    const original = await verifyOfflineCase(fixture('journey.json'));
    expect(reordered).toEqual(original);
    expect(reordered.verdict).toBe('pass');
  });

  it.each([
    [
      'digest-mismatch',
      (doc: JourneyDoc) => {
        doc.observation.sources[1].observations[1].correlation = 'demo-transfer-9';
      },
    ],
    [
      'unsupported-schema',
      (doc: JourneyDoc) => {
        doc.schemaVersion = 2;
      },
    ],
    [
      'invalid-case',
      (doc: JourneyDoc) => {
        // A complete window cannot also name a capture gap.
        doc.observation.sources[0].gap = 'truncated';
      },
    ],
    [
      'unknown-source',
      (doc: JourneyDoc) => {
        doc.assertions.push({ sourceId: 'nowhere', count: 'at-least-one' });
      },
    ],
    [
      'duplicate-offset',
      (doc: JourneyDoc) => {
        doc.observation.sources[1].observations[0].offset = 42;
      },
    ],
  ])('refuses a journey case with %s and exits 2', async (reason, edit) => {
    const doc = JSON.parse(await readFile(fixture('journey.json'), 'utf8'));
    edit(doc);
    const target = join(scratch, `${reason}.json`);
    await writeFile(target, JSON.stringify(doc));
    const program = new Command();
    registerRegressionCommand(program);
    const output = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    const priorExitCode = process.exitCode;
    try {
      await program.parseAsync(['regression', 'verify', target], { from: 'user' });
      expect(process.exitCode).toBe(2);
      expect(JSON.parse(String(output.mock.calls[0]?.[0]))).toMatchObject({
        verdict: 'not-verified',
        reason,
      });
    } finally {
      process.exitCode = priorExitCode;
    }
  });

  it('binds the journey report to its assertions, not to the correlation value', async () => {
    const original = await verifyOfflineCase(fixture('journey.json'));
    const doc = JSON.parse(await readFile(fixture('journey.json'), 'utf8'));
    doc.assertions[2].count = 'exactly-one';
    const target = join(scratch, 'stricter.json');
    await writeFile(target, JSON.stringify(doc));
    const stricter = await verifyOfflineCase(target);
    expect(stricter).toMatchObject({ verdict: 'pass' });
    if (!('assertionDigest' in stricter) || !('assertionDigest' in original)) {
      throw new Error('expected journey reports');
    }
    expect(stricter.observationDigest).toBe(original.observationDigest);
    expect(stricter.assertionDigest).not.toBe(original.assertionDigest);
  });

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

  it.each([
    ['digest-mismatch', (raw: string) => raw.replace('"pending"', '"ready"')],
    [
      'unsupported-schema',
      (raw: string) => raw.replace('"schemaVersion": 1', '"schemaVersion": 2'),
    ],
    ['invalid-case', (raw: string) => raw.replace('"revision": 1', '"revision": 0')],
    ['duplicate-key', (raw: string) => raw.replace(/^\{/, '{"caseId":"shadowed",')],
  ])('exits 2 with %s through the command', async (reason, edit) => {
    const target = join(scratch, `${reason}.json`);
    await writeFile(target, edit(await readFile(fixture('broken.json'), 'utf8')));
    const program = new Command();
    registerRegressionCommand(program);
    const output = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    const priorExitCode = process.exitCode;
    try {
      await program.parseAsync(['regression', 'verify', target], { from: 'user' });
      expect(process.exitCode).toBe(2);
      expect(JSON.parse(String(output.mock.calls[0]?.[0]))).toMatchObject({
        mode: 'offline-fixture',
        verdict: 'not-verified',
        reason,
      });
    } finally {
      process.exitCode = priorExitCode;
    }
  });

  it.each([
    [['regression', 'verify']],
    [['regression', 'verify', 'a.json', 'b.json']],
    [['regression', 'verify', '--live', 'a.json']],
    [['regression']],
  ])('reports usage error %j as not verified with exit 2', async (argv) => {
    const program = new Command();
    registerRegressionCommand(program);
    const output = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    const exit = vi.spyOn(process, 'exit').mockImplementation((code) => {
      throw new Error(`exit ${String(code)}`);
    });
    await expect(program.parseAsync(argv, { from: 'user' })).rejects.toThrow('exit 2');
    expect(exit).toHaveBeenCalledWith(2);
    const reports = output.mock.calls
      .map(([line]) => String(line))
      .filter((line) => line.startsWith('{'));
    // Not exit 1, which means an assertion did not match.
    expect(reports.map((line) => JSON.parse(line))).toEqual([
      expect.objectContaining({
        mode: 'offline-fixture',
        verdict: 'not-verified',
        reason: 'usage-error',
      }),
    ]);
  });

  it('keeps help as exit 0 without a report', async () => {
    const program = new Command();
    registerRegressionCommand(program);
    const output = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    const exit = vi.spyOn(process, 'exit').mockImplementation((code) => {
      throw new Error(`exit ${String(code)}`);
    });
    await expect(
      program.parseAsync(['regression', 'verify', '--help'], { from: 'user' })
    ).rejects.toThrow('exit 0');
    expect(exit).toHaveBeenCalledWith(0);
    expect(output.mock.calls.some(([line]) => String(line).startsWith('{'))).toBe(false);
  });

  it('refuses duplicate keys at any depth, comparing decoded names', async () => {
    const raw = await readFile(fixture('corrected.json'), 'utf8');
    const target = join(scratch, 'nested-duplicate.json');
    await writeFile(
      target,
      raw.replace('"kind": "status"', '"kind": "status", "\\u006bind": "json"')
    );
    expect(await verifyOfflineCase(target)).toEqual({
      verdict: 'not-verified',
      reason: 'duplicate-key',
    });
    // Equal strings that are values, or keys in sibling objects, are not duplicates.
    expect((await verifyOfflineCase(fixture('corrected.json'))).verdict).toBe('pass');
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
