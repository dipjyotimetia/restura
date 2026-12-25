import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ResponseTestsPanel, testsBadge, testsFailed } from './ResponseTestsPanel';

const base = { success: true, logs: [], errors: [], variables: {} };

describe('ResponseTestsPanel', () => {
  it('shows a how-to empty state when no test script ran', () => {
    render(<ResponseTestsPanel result={undefined} />);
    expect(screen.getByText(/No tests ran/)).toBeInTheDocument();
  });

  it('lists pass/fail results with a summary and failure messages', () => {
    render(
      <ResponseTestsPanel
        result={{
          ...base,
          tests: [
            { name: 'status is 200', passed: true },
            { name: 'has id', passed: false, error: 'expected undefined to exist' },
          ],
        }}
      />
    );
    expect(screen.getByText('1 passed, 1 failed · 2 total')).toBeInTheDocument();
    expect(screen.getByLabelText('Passed')).toBeInTheDocument();
    expect(screen.getByLabelText('Failed')).toBeInTheDocument();
    expect(screen.getByText('expected undefined to exist')).toBeInTheDocument();
  });

  it('labels a skipped pm.test as skipped and keeps it out of passed/failed', () => {
    render(
      <ResponseTestsPanel
        result={{
          ...base,
          tests: [
            { name: 'status is 200', passed: true },
            { name: 'todo', passed: true, skipped: true },
          ],
        }}
      />
    );
    expect(screen.getByText('1 passed, 1 skipped · 2 total')).toBeInTheDocument();
    expect(screen.getByLabelText('Skipped')).toBeInTheDocument();
    expect(screen.getAllByLabelText('Passed')).toHaveLength(1);
  });

  it('does not repeat failed assertions as script errors', () => {
    render(
      <ResponseTestsPanel
        result={{
          ...base,
          errors: ['✗ has id: nope'],
          tests: [{ name: 'has id', passed: false, error: 'nope' }],
        }}
      />
    );
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('surfaces test-script errors even when no assertions were recorded', () => {
    render(<ResponseTestsPanel result={{ ...base, success: false, errors: ['boom'] }} />);
    expect(screen.getByRole('alert')).toHaveTextContent('boom');
  });

  it('shows what a failed pre-request script reported, labelled as such', () => {
    const message = 'Script execution error: ReferenceError: tokn is not defined (line 2)';
    const preRequest = {
      ...base,
      success: false,
      errors: [message],
      logs: [
        { type: 'log' as const, message: 'signing request', timestamp: 1 },
        { type: 'error' as const, message, timestamp: 2 },
      ],
    };
    const test = { ...base, tests: [{ name: 'status is 200', passed: true }] };
    render(<ResponseTestsPanel result={test} preRequest={preRequest} />);

    expect(screen.getByRole('alert')).toHaveTextContent(`Pre-request script error${message}`);
    const logs = screen.getByRole('region', { name: 'Pre-request script logs' });
    expect(logs).toHaveTextContent('signing request');
    expect(logs).not.toHaveTextContent('ReferenceError');
    expect(screen.getByText('1 passed · 1 total')).toBeInTheDocument();
    expect(testsBadge({ preRequest, test })).toBe('1/1 · Error');
    expect(testsBadge({ preRequest })).toBe('Error');
    expect(testsBadge({ test })).toBe('1/1');
    expect(testsBadge({})).toBeUndefined();
  });
});

describe('testsFailed', () => {
  const result = (over: object) =>
    ({ success: true, tests: [], errors: [], logs: [], ...over }) as never;

  it('is true for a failed test or script, not for a skipped test', () => {
    expect(testsFailed(null)).toBe(false);
    expect(testsFailed({ test: result({ tests: [{ name: 'a', passed: true }] }) })).toBe(false);
    expect(
      testsFailed({ test: result({ tests: [{ name: 'a', passed: false, skipped: true }] }) })
    ).toBe(false);
    expect(testsFailed({ test: result({ tests: [{ name: 'a', passed: false }] }) })).toBe(true);
    expect(testsFailed({ preRequest: result({ errors: ['boom'] }) })).toBe(true);
  });
});
