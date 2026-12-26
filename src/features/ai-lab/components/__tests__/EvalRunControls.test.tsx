import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { EvalProgress } from '../../lib/evalRunner';
import { EvalRunControls } from '../EvalRunControls';

vi.mock('../../hooks/useEvalRun', () => ({
  dismissPendingReport: vi.fn(),
  resolveExecApproval: vi.fn(),
  useEvalExecApproval: () => null,
}));

const base = {
  running: false,
  progress: null,
  error: null,
  persistenceError: null,
  lastRunId: null,
  hasPendingReport: false,
  passCount: 0,
  runDisabledReason: null,
  onRun: vi.fn(),
  onStop: vi.fn(),
  onRetrySave: vi.fn(),
  onOpenReport: vi.fn(),
};

describe('EvalRunControls', () => {
  it('offers the sweep and CLI export only when idle, and explains a disabled run', () => {
    const onSweepEffort = vi.fn();
    const onExportForCli = vi.fn();
    const { rerender } = render(
      <EvalRunControls {...base} onSweepEffort={onSweepEffort} onExportForCli={onExportForCli} />
    );
    fireEvent.click(screen.getByRole('button', { name: /run at each effort level/i }));
    fireEvent.click(screen.getByRole('button', { name: /export for cli/i }));
    expect(onSweepEffort).toHaveBeenCalled();
    expect(onExportForCli).toHaveBeenCalled();
    rerender(
      <EvalRunControls
        {...base}
        onSweepEffort={onSweepEffort}
        onExportForCli={onExportForCli}
        runDisabledReason="Pick a model first."
      />
    );
    expect(screen.getByText('Pick a model first.')).toBeTruthy();
    expect(screen.getByRole('button', { name: /run at each effort level/i })).toBeDisabled();
    rerender(
      <EvalRunControls {...base} running sweepRemaining={1} onSweepEffort={onSweepEffort} />
    );
    expect(screen.queryByRole('button', { name: /run at each effort level/i })).toBeNull();
    expect(screen.getByText(/1 more run after this one/)).toBeTruthy();
    rerender(<EvalRunControls {...base} running sweepRemaining={3} />);
    expect(screen.getByText(/3 more runs after this one/)).toBeTruthy();
  });

  it('shows batch waiting, then the finished report link', () => {
    const onOpenReport = vi.fn();
    const running: EvalProgress = {
      completed: 1,
      total: 0,
      done: false,
      batch: { answered: 2, total: 5 },
    } as EvalProgress;
    const { rerender } = render(
      <EvalRunControls {...base} running progress={running} passCount={1} />
    );
    expect(screen.getByTestId('eval-batch-status').textContent).toContain('2 of 5');
    expect(screen.getByTestId('eval-run-status').textContent).toContain('Eval running');
    rerender(
      <EvalRunControls
        {...base}
        progress={{ ...running, done: true, total: 1 }}
        lastRunId="run-1"
        onOpenReport={onOpenReport}
        error="One model failed"
        persistenceError="Could not save"
        hasPendingReport
      />
    );
    expect(screen.queryByTestId('eval-batch-status')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'View report' }));
    expect(onOpenReport).toHaveBeenCalledWith('run-1');
    expect(screen.getByText('One model failed')).toBeTruthy();
    expect(screen.getByText('Could not save')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Retry report save' })).toBeTruthy();
  });
});
