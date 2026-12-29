import { expect, it } from 'vitest';
import type { LoadedRequest } from '../../runner/collectionLoader';
import { MaskingReporter } from '../mask';
import type { RunResult } from '../types';

it('hides the values in everything a reporter is given', () => {
  const secrets = new Set(['s3cret&"x', 's3cr', 'abc']);
  const seen: unknown[] = [];
  const keep = (value: unknown) => {
    seen.push(value);
  };
  const reporter = new MaskingReporter(
    { onStart: keep, onRequestStart: keep, onRequestComplete: keep, onEnd: keep },
    secrets
  );
  const request = { type: 'http', request: { name: 'late-value' } } as unknown as LoadedRequest;
  const row = {
    request,
    status: 200,
    passed: true,
    durationMs: 1,
    bodyBytes: 0,
    errorMessage: `a s3cret&"x b ${encodeURIComponent('s3cret&"x')} ${JSON.stringify('s3cret&"x')} s3cr abc`,
    responseHeaders: { 's3cret&"x': 'v' },
  };
  reporter.onRequestComplete(row);
  expect(seen[0]).toMatchObject({
    status: 200,
    errorMessage: 'a [redacted] b [redacted] "[redacted]" [redacted] abc',
    responseHeaders: { '[redacted]': 'v' },
  });
  // Read from the machine while the run is going on.
  secrets.add('late-value');
  reporter.onRequestStart(request);
  reporter.onEnd({ requests: [row] } as unknown as RunResult);
  expect(JSON.stringify(seen.slice(1))).not.toContain('late-value');
});

it('leaves the shape of the report alone', () => {
  const seen: RunResult[] = [];
  const reporter = new MaskingReporter(
    {
      onEnd: (result) => {
        seen.push(result);
      },
    },
    new Set(['requests', 'passed', 'http', 'note'])
  );
  const report = {
    requests: [{ request: { type: 'http', request: { url: 'http://a' } } }],
    summary: { passed: 1 },
    httpFileReport: { entries: [{ effect: 'note', kind: 'note', message: 'note' }] },
  };
  reporter.onEnd(report as unknown as RunResult);
  expect(seen[0]).toEqual({
    requests: [{ request: { type: 'http', request: { url: '[redacted]://a' } } }],
    summary: { passed: 1 },
    httpFileReport: { entries: [{ effect: 'note', kind: 'note', message: '[redacted]' }] },
  });
});
