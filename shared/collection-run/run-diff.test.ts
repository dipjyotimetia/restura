import { describe, expect, it } from 'vitest';
import { type DiffableRequest, type DiffableRun, diffCollectionRuns } from './run-diff';

const req = (id: string, over: Partial<DiffableRequest> = {}): DiffableRequest => ({
  itemId: id,
  itemName: `Request ${id}`,
  iteration: 0,
  status: 'success',
  httpStatus: 200,
  durationMs: 100,
  assertions: [{ name: 'status is 200', passed: true }],
  evidence: { hash: 'h', contentType: 'application/json', unavailable: false },
  ...over,
});

const run = (requests: DiffableRequest[], over: Partial<DiffableRun> = {}): DiffableRun => ({
  scopeName: 'Orders',
  startedAt: 1,
  durationMs: 10,
  outcome: 'completed',
  iterations: 1,
  configuration: { environmentName: 'staging', iterations: 1 },
  requests,
  summary: {
    total: requests.length,
    passed: requests.filter((r) => r.status === 'success').length,
    failed: requests.filter((r) => r.status === 'failed').length,
    skipped: 0,
  },
  ...over,
});

describe('diffCollectionRuns', () => {
  it('names new failures by the assertion that flipped, before anything else', () => {
    const diff = diffCollectionRuns(
      run([req('a'), req('b', { status: 'failed', error: 'timeout' })]),
      run([
        req('a', {
          status: 'failed',
          httpStatus: 500,
          assertions: [{ name: 'status is 200', passed: false }],
        }),
        req('b'),
      ])
    );
    expect(diff.changes.map((c) => c.kind)).toEqual(['newly-failing', 'fixed', 'status-changed']);
    expect(diff.changes[0]?.detail).toBe(
      'Request a now fails: assertion "status is 200" now fails.'
    );
    expect(diff.changes[2]?.detail).toBe('Request a returned 500 instead of 200.');
    expect(diff.headline).toBe(
      '1 request started failing, 1 request fixed, 1 status code changed (1/2 → 1/2 passed).'
    );
  });

  it('reports body changes only when both sides kept a hash, and slowdowns past both thresholds', () => {
    const diff = diffCollectionRuns(
      run([req('a'), req('b'), req('c'), req('d', { durationMs: 100 })]),
      run([
        req('a', { evidence: { hash: 'h2', contentType: 'text/html', unavailable: false } }),
        req('b', { evidence: { hash: 'h2', contentType: 'application/json', unavailable: true } }),
        req('c', { durationMs: 250 }),
        req('d', { durationMs: 400 }),
      ])
    );
    expect(diff.changes.map((c) => `${c.kind}:${c.itemId}`)).toEqual([
      'body-changed:a',
      'slower:d',
    ]);
    expect(diff.changes[0]?.detail).toContain('content type application/json → text/html');
    expect(diff.unchanged).toBe(2);
  });

  it('lists added and removed requests per iteration, plus setup changes', () => {
    const diff = diffCollectionRuns(
      run([req('a'), req('gone')], { iterations: 2 }),
      run([req('a'), req('new', { iteration: 1 })], {
        iterations: 3,
        outcome: 'aborted',
        configuration: { environmentName: 'prod', iterations: 3 },
      })
    );
    expect(diff.changes.map((c) => c.detail)).toEqual([
      'Request new (iteration 2) ran only in the newer run.',
      'Request gone (iteration 1) ran only in the older run.',
    ]);
    expect(diff.setup).toEqual([
      'Environment changed: staging → prod.',
      'Iterations changed: 2 → 3.',
      'The newer run was stopped before it finished.',
    ]);
  });

  it('matches a setNextRequest loop visit by visit, and reports an extra visit as added', () => {
    const poll = (status: 'success' | 'failed') =>
      req('poll', {
        status,
        assertions: [{ name: 'job done', passed: status === 'success' }],
      });
    const same = diffCollectionRuns(
      run([poll('failed'), poll('failed'), poll('success')]),
      run([poll('failed'), poll('failed'), poll('success')])
    );
    expect(same.changes).toEqual([]);
    expect(same.unchanged).toBe(3);

    const longer = diffCollectionRuns(
      run([poll('failed'), poll('success')]),
      run([poll('failed'), poll('failed'), poll('success')])
    );
    expect(longer.changes.map((c) => [c.kind, c.visit, c.detail])).toEqual([
      ['newly-failing', 1, 'Request poll (run 2) now fails: assertion "job done" now fails.'],
      ['added', 2, 'Request poll (run 3) ran only in the newer run.'],
    ]);
  });

  it('compares environments only when both runs recorded their setup', () => {
    const diff = diffCollectionRuns(
      run([req('a')], { configuration: undefined }),
      run([req('a')], { configuration: { environmentName: 'prod', iterations: 1 } })
    );
    expect(diff.setup).toEqual([]);
  });

  it('says so when nothing changed', () => {
    const diff = diffCollectionRuns(run([req('a')]), run([req('a', { durationMs: 120 })]));
    expect(diff.changes).toEqual([]);
    expect(diff.headline).toBe('No changes in results (1/1 → 1/1 passed).');
  });

  it('falls back to the error or failing assertions when nothing flipped', () => {
    const before = run([req('a', { status: 'skipped', assertions: [] })]);
    expect(
      diffCollectionRuns(before, run([req('a', { status: 'failed', error: 'ECONNREFUSED' })]))
        .changes[0]?.detail
    ).toBe('Request a now fails: ECONNREFUSED.');
    expect(
      diffCollectionRuns(
        before,
        run([req('a', { status: 'failed', assertions: [{ name: 'has id', passed: false }] })])
      ).changes[0]?.detail
    ).toBe('Request a now fails: assertion "has id" fails.');
  });
});
