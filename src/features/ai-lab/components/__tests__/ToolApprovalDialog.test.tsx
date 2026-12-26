import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { ToolApprovalDialog } from '../ApprovalDialog';

const request = {
  approvalId: 'approval',
  toolCallId: 'call',
  toolName: 'write_file',
  arguments: { path: '/tmp/x' },
  permissionClass: 'mutation' as const,
};

function Harness({ onResolve }: { onResolve: (d: 'approved' | 'denied') => void }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Run
      </button>
      {open && (
        <ToolApprovalDialog
          request={request}
          onResolve={(decision) => {
            onResolve(decision);
            setOpen(false);
          }}
        />
      )}
    </>
  );
}

describe('ToolApprovalDialog', () => {
  it('is a modal alert dialog that focuses Deny first', async () => {
    const user = userEvent.setup();
    render(<Harness onResolve={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: 'Run' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Allow this tool call?' });
    expect(dialog).toHaveTextContent('write_file can change data.');
    expect(screen.getByRole('button', { name: 'Deny tool call' })).toHaveFocus();
  });

  it('treats Escape as deny and returns focus to where it was', async () => {
    const user = userEvent.setup();
    const onResolve = vi.fn();
    render(<Harness onResolve={onResolve} />);
    const run = screen.getByRole('button', { name: 'Run' });
    await user.click(run);
    await screen.findByRole('alertdialog');
    await user.keyboard('{Escape}');
    expect(onResolve).toHaveBeenCalledWith('denied');
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    await waitFor(() => expect(run).toHaveFocus());
  });

  it('approves only from the explicit button', async () => {
    const user = userEvent.setup();
    const onResolve = vi.fn();
    render(<Harness onResolve={onResolve} />);
    await user.click(screen.getByRole('button', { name: 'Run' }));
    await user.click(await screen.findByRole('button', { name: 'Approve tool call' }));
    expect(onResolve).toHaveBeenCalledExactlyOnceWith('approved');
  });
});
