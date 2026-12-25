import { describe, expect, it } from 'vitest';
import type { LoadedRequest } from '../../runner/collectionLoader';
import { formatRequestLine, formatSummaryLine, passedCount, rowLabel } from '../format';
import { renderHtml } from '../html';
import { renderJUnitXml } from '../junit';
import { redactRunResult } from '../redact';
import { TuiReporter, type TuiState } from '../tui';
import type { RequestRunResult, RunResult } from '../types';

const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'g');
const plain = (text: string) => text.replace(ANSI, '');

function row(name: string, over: Partial<RequestRunResult> = {}): RequestRunResult {
  const request = { name, type: 'http', method: 'GET', url: '/', headers: [], params: [] };
  return {
    request: {
      relativePath: name,
      folderPath: [],
      type: 'http',
      request,
    } as never as LoadedRequest,
    status: 200,
    passed: true,
    durationMs: 2,
    bodyBytes: 0,
    ...over,
  };
}

const failedTest = row('Fails test', {
  passed: false,
  assertions: [
    { name: 'fine', passed: true },
    { name: 'always bad', passed: false, error: 'expected 1 to equal 2' },
    { name: 'no reason', passed: false },
  ],
});
const notFound = row('Missing', { status: 404, passed: false });
const skipped = row('Left out', { status: 0, skipped: true });
const recovered = row('main/flaky', {
  status: 503,
  recovered: 'Criterion not met, Bearer abcdefghijklmnop1234',
});
const workflow = row('main/sub', { status: 0, kind: 'workflow' });
const message = row('main/wait', { status: 0, kind: 'kafka', passed: false, errorMessage: 'late' });

const run: RunResult = {
  meta: { collectionName: 'C', collectionDir: '/x', startedAt: 1 },
  durationMs: 1000,
  requests: [failedTest, notFound, skipped, recovered, workflow, message],
  summary: { total: 6, passed: 3, failed: 2, errored: 1, skipped: 1 },
};

describe('terminal lines', () => {
  it('name each test that failed and why', () => {
    const lines = plain(formatRequestLine(failedTest)).split('\n');
    expect(lines[0]).toContain('✗ GET Fails test — 200');
    expect(lines.slice(1).map((line) => line.trim())).toEqual([
      '✗ always bad: expected 1 to equal 2',
      '✗ no reason',
    ]);
  });

  it('do not tick a skipped request', () => {
    expect(plain(formatRequestLine(skipped))).toContain('○ GET Left out — skipped');
  });

  it('say that a step was recovered, without its secrets', () => {
    const text = plain(formatRequestLine(recovered));
    expect(text).toContain('↻ GET main/flaky — 503');
    expect(text).toContain('recovered from: Criterion not met');
    expect(text).not.toContain('abcdefghijklmnop1234');
  });

  it('call a step that is no request what it is', () => {
    expect(rowLabel(workflow)).toBe('WORKFLOW');
    expect(plain(formatRequestLine(workflow))).toContain('✓ WORKFLOW main/sub — ok');
    expect(plain(formatRequestLine({ ...workflow, passed: false }))).toContain('— failed');
  });

  it('count skipped requests apart from passed ones', () => {
    expect(passedCount(run)).toBe(2);
    expect(plain(formatSummaryLine(run))).toBe(
      '2/6 passed (2 failed, 1 errored, 1 skipped) in 1.00s'
    );
  });
});

describe('HTML report', () => {
  const html = renderHtml(run);

  it('gives the reason of every red row', () => {
    expect(html).toContain('<div class="err-msg">always bad: expected 1 to equal 2</div>');
    expect(html).toContain('<div class="err-msg">no reason</div>');
    expect(html).toContain('<div class="err-msg">HTTP 404</div>');
  });

  it('shows skipped and recovered rows as such', () => {
    expect(html).toContain('<tr class="skip">');
    expect(html).toContain('2 passed</span>');
    expect(html).toContain('<span>1 skipped</span>');
    expect(html).toContain('recovered from: Criterion not met');
    expect(html).not.toContain('abcdefghijklmnop1234');
  });
});

describe('JUnit report', () => {
  const xml = renderJUnitXml(run);

  it('passes a recovered step and keeps the reason as output', () => {
    expect(xml).toMatch(
      /name="main\/flaky" time="0\.002"><system-out>recovered from: Criterion not met/
    );
  });

  it('names the kind of a row that is no request', () => {
    expect(xml).toContain('classname="workflow" name="main/sub"');
    expect(xml).toContain('classname="kafka" name="main/wait"');
  });
});

it('redacts the reason of a recovered step in the JSON report', () => {
  expect(JSON.stringify(redactRunResult(run))).not.toContain('abcdefghijklmnop1234');
});

it('the live box keeps skipped requests out of both counts', () => {
  const tui = new TuiReporter();
  for (const result of run.requests) tui.onRequestComplete(result);
  const { state } = tui as unknown as { state: TuiState };
  expect(state.rows.map(({ method, outcome }) => [method, outcome])).toEqual([
    ['GET', 'fail'],
    ['GET', 'fail'],
    ['GET', 'skip'],
    ['GET', 'pass'],
    ['WORKFLOW', 'pass'],
    ['KAFKA', 'error'],
  ]);
});
