import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { KafkaOffsetResetPanel } from '../KafkaOffsetResetPanel';

const manager = vi.hoisted(() => ({
  resetGroupOffsets: vi.fn(),
  deleteGroupOffsets: vi.fn(),
}));

vi.mock('@/features/kafka/lib/kafkaManager', () => ({
  kafkaManager: manager,
}));

vi.mock('@/components/ui/select', () => ({
  Select: ({
    value,
    onValueChange,
    children,
  }: {
    value: string;
    onValueChange: (value: string) => void;
    children: ReactNode;
  }) => (
    <select value={value} onChange={(event) => onValueChange(event.target.value)}>
      {children}
    </select>
  ),
  SelectTrigger: ({ children }: { children: ReactNode }) => <>{children}</>,
  SelectValue: () => null,
  SelectContent: ({ children }: { children: ReactNode }) => <>{children}</>,
  SelectItem: ({ value, children }: { value: string; children: ReactNode }) => (
    <option value={value}>{children}</option>
  ),
}));

const offsets = [
  { topic: 'orders', partition: 0, committed: '7', logEnd: '12', lag: '5' },
  { topic: 'orders', partition: 1, committed: null, logEnd: '0', lag: '0' },
  { topic: 'audit', partition: 0, committed: '2', logEnd: '4', lag: '2' },
];

function renderPanel(overrides: { offsets?: typeof offsets } = {}) {
  const onChanged = vi.fn(async () => {});
  const run = vi.fn((action: () => Promise<unknown>) => action());
  const view = render(
    <KafkaOffsetResetPanel
      connectionId="c1"
      groupId="g1"
      offsets={overrides.offsets ?? offsets}
      busy={false}
      run={run as never}
      onChanged={onChanged}
    />
  );
  return { ...view, onChanged };
}

describe('KafkaOffsetResetPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    manager.resetGroupOffsets.mockResolvedValue({
      ok: true,
      offsets: [
        { topic: 'audit', partition: 0, previous: '2', offset: '0', note: 'clamped-earliest' },
      ],
      skipped: [{ topic: 'orders', partition: 1, reason: 'no-committed-offset' }],
      dryRun: true,
    });
    manager.deleteGroupOffsets.mockResolvedValue({
      ok: true,
      deleted: [{ topic: 'audit', partitions: [0] }],
      skipped: [],
    });
  });

  it('renders nothing without committed offsets', () => {
    const { container } = renderPanel({ offsets: [] });
    expect(container).toBeEmptyDOMElement();
  });

  it('previews a shift across all topics, then applies it behind a confirmation', async () => {
    const user = userEvent.setup();
    const { onChanged } = renderPanel();
    const [scope, target] = screen.getAllByRole('combobox');
    await user.selectOptions(scope!, '*');
    // 'specific' is not offered for the all-topics scope.
    expect(screen.queryByRole('option', { name: 'Specific offsets' })).toBeNull();
    await user.selectOptions(target!, 'shift');

    const shiftInput = screen.getByLabelText('Shift by');
    await user.type(shiftInput, 'abc');
    expect(screen.getByRole('button', { name: 'Preview reset' })).toBeDisabled();
    await user.clear(shiftInput);
    await user.type(shiftInput, '-5');

    await user.click(screen.getByRole('button', { name: 'Preview reset' }));
    await waitFor(() =>
      expect(manager.resetGroupOffsets).toHaveBeenCalledWith({
        connectionId: 'c1',
        groupId: 'g1',
        allTopics: true,
        to: 'shift',
        shift: -5,
        dryRun: true,
      })
    );
    expect(await screen.findByText('Preview. Nothing has changed yet.')).toBeVisible();
    expect(screen.getByText('Skipped orders partition 1 (no committed offset).')).toBeVisible();
    expect(screen.getByText('Stopped at the earliest')).toBeVisible();
    expect(onChanged).not.toHaveBeenCalled();

    manager.resetGroupOffsets.mockResolvedValueOnce({
      ok: true,
      offsets: [{ topic: 'audit', partition: 0, previous: '2', offset: '0' }],
      skipped: [],
      dryRun: false,
    });
    await user.click(screen.getByRole('button', { name: 'Reset offsets' }));
    expect(screen.getByRole('alertdialog')).toHaveTextContent(
      'Reset the offsets of every committed topic?'
    );
    await user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Reset offsets' })
    );
    await waitFor(() => expect(onChanged).toHaveBeenCalledOnce());
    expect(manager.resetGroupOffsets).toHaveBeenLastCalledWith({
      connectionId: 'c1',
      groupId: 'g1',
      allTopics: true,
      to: 'shift',
      shift: -5,
    });
    expect(await screen.findByText('Offsets reset.')).toBeVisible();
  });

  it('resets a single topic to a date/time as epoch milliseconds', async () => {
    const user = userEvent.setup();
    renderPanel();
    const [scope, target] = screen.getAllByRole('combobox');
    await user.selectOptions(scope!, 'orders');
    await user.selectOptions(target!, 'timestamp');
    expect(screen.getByRole('button', { name: 'Reset offsets' })).toBeDisabled();
    const input = screen.getByLabelText('Date and time');
    await user.type(input, '2026-01-02T03:04:05');
    await user.click(screen.getByRole('button', { name: 'Reset offsets' }));
    await user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Reset offsets' })
    );
    await waitFor(() =>
      expect(manager.resetGroupOffsets).toHaveBeenCalledWith({
        connectionId: 'c1',
        groupId: 'g1',
        topic: 'orders',
        to: 'timestamp',
        timestamp: new Date('2026-01-02T03:04:05').getTime(),
      })
    );
  });

  it('deletes committed offsets for the selected topic after confirmation', async () => {
    const user = userEvent.setup();
    const { onChanged } = renderPanel();
    // Default scope is the first committed topic (sorted): audit.
    await user.click(screen.getByRole('button', { name: /Delete offsets/ }));
    expect(screen.getByRole('alertdialog')).toHaveTextContent(
      'Delete the committed offsets of "audit"?'
    );
    await user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete offsets' })
    );
    await waitFor(() =>
      expect(manager.deleteGroupOffsets).toHaveBeenCalledWith({
        connectionId: 'c1',
        groupId: 'g1',
        topic: 'audit',
      })
    );
    expect(await screen.findByText('Deleted the committed offsets of 1 partition.')).toBeVisible();
    expect(onChanged).toHaveBeenCalledOnce();
  });

  it('reports deleted topics skipped by an all-topics delete', async () => {
    manager.deleteGroupOffsets.mockResolvedValueOnce({
      ok: true,
      deleted: [{ topic: 'audit', partitions: [0] }],
      skipped: [{ topic: 'gone', partition: 0, reason: 'unknown-topic' }],
    });
    const user = userEvent.setup();
    renderPanel();
    await user.selectOptions(screen.getAllByRole('combobox')[0]!, '*');
    await user.click(screen.getByRole('button', { name: /Delete offsets/ }));
    await user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete offsets' })
    );
    expect(
      await screen.findByText(
        'Deleted the committed offsets of 1 partition. Skipped 1 on topics that no longer exist.'
      )
    ).toBeVisible();
  });

  it('clears applied results and delete notes when the scope or target changes', async () => {
    manager.resetGroupOffsets.mockResolvedValueOnce({
      ok: true,
      offsets: [{ topic: 'audit', partition: 0, previous: '2', offset: '4' }],
      skipped: [],
      dryRun: false,
    });
    const user = userEvent.setup();
    renderPanel();
    const [scope, target] = screen.getAllByRole('combobox');
    await user.click(screen.getByRole('button', { name: 'Reset offsets' }));
    await user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Reset offsets' })
    );
    expect(await screen.findByText('Offsets reset.')).toBeVisible();
    await user.selectOptions(target!, 'earliest');
    expect(screen.queryByTestId('kafka-offset-outcome')).toBeNull();

    await user.click(screen.getByRole('button', { name: /Delete offsets/ }));
    await user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete offsets' })
    );
    expect(await screen.findByText(/Deleted the committed offsets/)).toBeVisible();
    await user.selectOptions(scope!, 'orders');
    expect(screen.queryByText(/Deleted the committed offsets/)).toBeNull();
  });

  it('cancels pending confirmations without mutating', async () => {
    const user = userEvent.setup();
    renderPanel();
    await user.click(screen.getByRole('button', { name: 'Reset offsets' }));
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('button', { name: 'Reset offsets' })).toBeEnabled();
    await user.click(screen.getByRole('button', { name: /Delete offsets/ }));
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('button', { name: /Delete offsets/ })).toBeVisible();
    expect(manager.resetGroupOffsets).not.toHaveBeenCalled();
    expect(manager.deleteGroupOffsets).not.toHaveBeenCalled();
  });

  it('does not carry specific offsets across topics that share partition numbers', async () => {
    const user = userEvent.setup();
    renderPanel();
    const [scope, target] = screen.getAllByRole('combobox');
    await user.selectOptions(target!, 'specific');
    const auditP0 = screen.getByLabelText('Offset for partition 0');
    expect(auditP0).toHaveValue('2');
    await user.clear(auditP0);
    await user.type(auditP0, '1');

    await user.selectOptions(scope!, 'orders');
    expect(screen.getByLabelText('Offset for partition 0')).toHaveValue('7');
    expect(screen.getByLabelText('Offset for partition 1')).toHaveValue('0');

    // Edits made on a topic survive switching away and back.
    await user.selectOptions(scope!, 'audit');
    expect(screen.getByLabelText('Offset for partition 0')).toHaveValue('1');
  });

  it('switches away from specific when the all-topics scope is chosen', async () => {
    const user = userEvent.setup();
    renderPanel();
    const [scope, target] = screen.getAllByRole('combobox');
    await user.selectOptions(target!, 'specific');
    expect(screen.getByLabelText('Offset for partition 0')).toHaveValue('2');
    await user.selectOptions(scope!, '*');
    expect(target).toHaveValue('latest');
    expect(screen.queryByLabelText('Offset for partition 0')).toBeNull();
  });

  it('does not refresh or show an outcome when the mutations fail', async () => {
    manager.resetGroupOffsets.mockResolvedValueOnce({ ok: false, error: 'group not empty' });
    manager.deleteGroupOffsets.mockResolvedValueOnce({ ok: false, error: 'nope' });
    const user = userEvent.setup();
    const { onChanged } = renderPanel();
    await user.click(screen.getByRole('button', { name: 'Preview reset' }));
    await waitFor(() => expect(manager.resetGroupOffsets).toHaveBeenCalled());
    await user.click(screen.getByRole('button', { name: /Delete offsets/ }));
    await user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete offsets' })
    );
    await waitFor(() => expect(manager.deleteGroupOffsets).toHaveBeenCalled());
    expect(screen.queryByTestId('kafka-offset-outcome')).toBeNull();
    expect(onChanged).not.toHaveBeenCalled();
  });
});
