import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { CollectionRequestResult } from '../../lib/collectionRunner';
import { RunResultRow } from '../RunResultRow';

const row = (over: Partial<CollectionRequestResult>, showIteration = false) =>
  render(
    <RunResultRow
      showIteration={showIteration}
      result={{
        itemId: 'r',
        itemName: 'Get users',
        protocol: 'http',
        iteration: 1,
        status: 'success',
        assertions: [],
        ...over,
      }}
    />
  ).container.textContent;

describe('RunResultRow', () => {
  it('counts skipped tests apart from passed and failed ones', () => {
    const assertions = [
      { name: 'a', passed: true },
      { name: 'b', passed: false },
      { name: 'c', passed: true, skipped: true },
    ];
    expect(row({ assertions })).toContain('1 of 3 tests passed, 1 skipped');
    expect(row({ assertions: assertions.slice(0, 2) })).toMatch(/1 of 2 tests passed(?!,)/);
    const [passed, , skipped] = assertions as [never, never, never];
    expect(row({ assertions: [passed, skipped] })).toContain('1 test passed, 1 skipped');
    expect(row({ assertions: [passed, passed] })).toContain('2 tests passed');
  });

  it('shows time and status, and the iteration only when asked', () => {
    expect(row({ durationMs: 12, httpStatus: 200 })).toContain('12ms200');
    expect(screen.queryByText('#2')).toBeNull();
    expect(row({ status: 'failed', httpStatus: 500, error: 'boom' }, true)).toMatch(/#2500boom/);
  });

  it('shows the chip of the request, or its protocol in an older run', () => {
    expect(row({ chip: { type: 'graphql', method: undefined } })).toMatch(/^GQL/);
    expect(row({ chip: { type: 'http', method: 'POST' } })).toMatch(/^POST/);
    expect(row({})).toMatch(/^HTTP/);
  });

  it('says why a request was skipped', () => {
    expect(row({ status: 'skipped', skippedReason: 'Not supported' })).toContain('Not supported');
  });
});
