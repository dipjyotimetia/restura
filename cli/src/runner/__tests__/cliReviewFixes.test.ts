/**
 * Regressions for the 2026-12-19 CLI review: each case fails on the code
 * before the fix.
 */
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildReporters } from '../../commands/run';
import { recoverSwallowedCollection } from '../../commands/runFlags';
import { formatSummaryLine } from '../../reporters/format';
import { renderHtml } from '../../reporters/html';
import { escapeXml, renderJUnitXml } from '../../reporters/junit';
import { formatLatencyStatsReport } from '../../reporters/stats';
import type { RunResult } from '../../reporters/types';
import { writeReportFile } from '../../reporters/writeReportFile';

import { loadEnv } from '../envLoader';
import { resolveBrokerUrl } from '../executors/broker-guard';
import { sharedCoreFailure } from '../executors/failure';
import { resolvePinnedMcpAddress } from '../pinnedMcpFetch';
import { MAX_RETRY_AFTER_MS, retryDelayMs } from '../retry';

const tmp = () => mkdtempSync(join(tmpdir(), 'restura-review-'));

const emptyResult = (over: Partial<RunResult> = {}): RunResult => ({
  meta: { collectionName: 'C', collectionDir: '/x', startedAt: 1 },
  durationMs: 10,
  requests: [],
  summary: { total: 0, passed: 0, failed: 0, errored: 0 },
  ...over,
});

describe('YAML env files keep unquoted scalars as written', () => {
  it('does not re-serialise numbers', async () => {
    const dir = tmp();
    const file = join(dir, 'env.yaml');
    writeFileSync(
      file,
      'zip: 01234\nver: 1.0\nhex: 0x10\nbig: 12345678901234567890\nflag: True\nnone: ~\nname: x\n'
    );
    expect(await loadEnv(file)).toEqual({
      zip: '01234',
      ver: '1.0',
      hex: '0x10',
      big: '12345678901234567890',
      flag: 'true',
      name: 'x',
    });
  });

  it('still loads a file with an explicit core tag', async () => {
    const file = join(tmp(), 'env.yml');
    writeFileSync(file, 'a: !!int "5"\nb: !!bool "true"\n');
    expect(await loadEnv(file)).toEqual({ a: '5', b: 'true' });
  });
});

describe('retry backoff', () => {
  it('is capped like Retry-After', () => {
    const outcome = { status: 0, passed: false, durationMs: 0, bodyBytes: 0 };
    expect(retryDelayMs(outcome, 20, 250)).toBe(MAX_RETRY_AFTER_MS);
    expect(retryDelayMs(outcome, 1, 250)).toBe(500);
  });
});

describe('IPv6 literal MCP URLs', () => {
  it('are checked as literals, not sent to DNS', async () => {
    await expect(resolvePinnedMcpAddress('http://[::1]:3000/mcp', true)).resolves.toEqual({
      host: '::1',
      ip: '::1',
    });
    await expect(resolvePinnedMcpAddress('http://[::1]:3000/mcp', false)).rejects.toThrow(
      /rejected|Refusing/
    );
  });
});

describe('broker dial address', () => {
  it('returns the vetted literal IP to dial', async () => {
    const r = await resolveBrokerUrl('mqtt://127.0.0.1:1883', { allowLocalhost: true });
    expect(r.ip).toBe('127.0.0.1');
    await expect(
      resolveBrokerUrl('mqtt://127.0.0.1:1883', { allowLocalhost: false })
    ).rejects.toThrow();
  });
});

describe('shared-core failure classification', () => {
  it('treats the DNS guard refusal as a refusal, not a network failure', () => {
    expect(
      sharedCoreFailure(
        502,
        'Proxy request failed: Refusing to connect to loopback address 127.0.0.1 for vm: localhost is disabled'
      )
    ).toEqual({ refused: true });
    expect(
      sharedCoreFailure(
        502,
        'DNS resolution for x returned private address 10.0.0.1; refusing to connect'
      )
    ).toEqual({ refused: true });
    expect(sharedCoreFailure(502, 'Proxy request failed: connect ECONNREFUSED')).toEqual({
      transportError: true,
    });
  });
});

describe('reporters', () => {
  it('strips U+FFFE / U+FFFF from XML', () => {
    expect(escapeXml('a\uFFFEb\uFFFFc')).toBe('abc');
  });

  it('marks an interrupted or empty run in JUnit and HTML', () => {
    const xml = renderJUnitXml(emptyResult({ interrupted: true }));
    expect(xml).toContain('name="run interrupted"');
    expect(xml).toMatch(/errors="1"/);
    expect(renderJUnitXml(emptyResult())).toContain('name="no requests ran"');
    expect(renderHtml(emptyResult({ interrupted: true }))).toContain('run interrupted');
    expect(renderHtml(emptyResult())).toContain('no requests ran');
  });

  it('strips control sequences from the collection name in stats', () => {
    const out = formatLatencyStatsReport(
      emptyResult({
        meta: { collectionName: 'C\u001b]0;pwn\u0007', collectionDir: '/x', startedAt: 1 },
      })
    );
    expect(out).not.toContain('\u001b');
  });

  it('does not print an empty or interrupted run as a green pass', () => {
    expect(formatSummaryLine(emptyResult())).toContain('no requests ran');
    expect(formatSummaryLine(emptyResult({ interrupted: true }))).toContain('run interrupted');
  });

  it('creates the report directory', async () => {
    const path = join(tmp(), 'reports', 'nested', 'out.xml');
    await writeReportFile(path, '<x/>');
    expect(readFileSync(path, 'utf8')).toBe('<x/>');
  });

  it('refuses output paths no selected reporter writes', () => {
    expect(() => buildReporters({ reporter: 'live', output: 'r.json' })).toThrow(/file reporter/);
    expect(() => buildReporters({ reporter: 'live', reporterOutput: ['junit=x.xml'] })).toThrow(
      /not selected/
    );
  });
});

describe('variadic flags', () => {
  it('give back a swallowed collection path', () => {
    const opts = { envVar: ['a=1', 'b=2', './coll'] };
    expect(recoverSwallowedCollection(opts)).toBe('./coll');
    expect(opts.envVar).toEqual(['a=1', 'b=2']);
    const out = { reporterOutput: ['junit=x.xml', './coll'] };
    expect(recoverSwallowedCollection(out)).toBe('./coll');
    expect(recoverSwallowedCollection({ envVar: ['a=1'] })).toBeUndefined();
    // A forgotten `=` is not mistaken for a collection.
    expect(recoverSwallowedCollection({ envVar: ['novalue'] })).toBeUndefined();
  });
});
