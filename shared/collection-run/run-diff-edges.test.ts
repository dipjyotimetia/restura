import { describe, expect, it } from 'vitest';
import { type DiffableRequest, type DiffableRun, diffCollectionRuns } from './run-diff';

const req = (id: string, over: Partial<DiffableRequest> = {}): DiffableRequest => ({
  itemId: id,
  itemName: `Request ${id}`,
  iteration: 0,
  status: 'success',
  httpStatus: 200,
  durationMs: 100,
  assertions: [],
  evidence: { hash: 'h', contentType: 'application/json', unavailable: false },
  ...over,
});

const run = (requests: DiffableRequest[], over: Partial<DiffableRun> = {}): DiffableRun => ({
  scopeName: 'Orders',
  startedAt: 1,
  durationMs: 10,
  outcome: 'completed',
  iterations: 1,
  requests,
  summary: { total: requests.length, passed: 0, failed: 0, skipped: 0 },
  ...over,
});

describe('diffCollectionRuns edges', () => {
  it('lists at most three flipped assertions and counts the rest', () => {
    const names = ['a', 'b', 'c', 'd', 'e'];
    const diff = diffCollectionRuns(
      run([req('x', { assertions: names.map((name) => ({ name, passed: true })) })]),
      run([
        req('x', {
          status: 'failed',
          assertions: names.map((name) => ({ name, passed: false })),
        }),
      ])
    );
    expect(diff.changes[0]?.detail).toBe(
      'Request x now fails: assertion "a", "b", "c" and 2 more now fails.'
    );
  });

  it('falls back to the error, failing assertions, or a plain failure', () => {
    const failing = (over: Partial<DiffableRequest>) =>
      diffCollectionRuns(run([req('x')]), run([req('x', { status: 'failed', ...over })])).changes[0]
        ?.detail;
    expect(failing({ error: 'socket hang up' })).toBe('Request x now fails: socket hang up.');
    expect(
      failing({
        assertions: [
          { name: 'skipped one', passed: false, skipped: true },
          { name: 'body ok', passed: false },
        ],
      })
    ).toBe('Request x now fails: assertion "body ok" fails.');
    expect(failing({})).toBe('Request x now fails: it failed.');
  });

  it('names a missing content type and a missing environment', () => {
    const diff = diffCollectionRuns(
      run([req('x', { evidence: { hash: 'h', contentType: '', unavailable: false } })], {
        configuration: { iterations: 1 },
      }),
      run([req('x', { evidence: { hash: 'h2', contentType: 'text/plain', unavailable: false } })], {
        configuration: { environmentName: 'prod', iterations: 1 },
      })
    );
    expect(diff.changes[0]?.detail).toBe(
      'Request x returned a different response body (content type none → text/plain).'
    );
    expect(diff.setup).toContain('Environment changed: none → prod.');
    const back = diffCollectionRuns(
      run([req('x')], { configuration: { environmentName: 'prod', iterations: 1 } }),
      run([req('x', { evidence: { hash: 'h2', contentType: '', unavailable: false } })], {
        configuration: { iterations: 1 },
      })
    );
    expect(back.changes[0]?.detail).toContain('application/json → none');
    expect(back.setup).toContain('Environment changed: prod → none.');
  });

  it('says how each run ended when it did not complete', () => {
    const diff = diffCollectionRuns(
      run([], { outcome: 'failed', iterations: 1 }),
      run([], { outcome: 'aborted', iterations: 2 })
    );
    expect(diff.setup).toEqual([
      'Iterations changed: 1 → 2.',
      'The newer run was stopped before it finished.',
      'The older run failed before it finished.',
    ]);
    const other = diffCollectionRuns(
      run([], { outcome: 'aborted' }),
      run([], { outcome: 'failed' })
    );
    expect(other.setup).toEqual([
      'The newer run failed before it finished.',
      'The older run was stopped before it finished.',
    ]);
    expect(other.headline).toBe('No changes in results (0/0 → 0/0 passed).');
  });

  it('ignores status and duration when either side did not record them', () => {
    const diff = diffCollectionRuns(
      run([req('x', { httpStatus: undefined, durationMs: undefined })]),
      run([req('x', { httpStatus: 500, durationMs: 9000 })])
    );
    expect(diff.changes).toEqual([]);
    expect(diff.unchanged).toBe(1);
  });
});
