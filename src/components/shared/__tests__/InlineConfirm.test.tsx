import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { InlineConfirm } from '@/components/shared/InlineConfirm';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';

function Harness({
  onConfirm,
  onClose,
}: {
  onConfirm: () => void;
  onClose: (open: boolean) => void;
}) {
  const [asking, setAsking] = useState(false);
  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent aria-describedby={undefined}>
        <DialogTitle>Cookies</DialogTitle>
        <button type="button" onClick={() => setAsking(true)}>
          Clear
        </button>
        <InlineConfirm
          open={asking}
          onOpenChange={setAsking}
          title="Delete 3 cookies?"
          confirmText="Delete cookies"
          variant="destructive"
          onConfirm={onConfirm}
        />
      </DialogContent>
    </Dialog>
  );
}

function ask() {
  const onConfirm = vi.fn();
  const onClose = vi.fn();
  render(<Harness onConfirm={onConfirm} onClose={onClose} />);
  const opener = screen.getByRole('button', { name: 'Clear' });
  opener.focus();
  fireEvent.click(opener);
  return { onConfirm, onClose, opener };
}

describe('InlineConfirm', () => {
  it('asks inside the dialog, with focus on Cancel', () => {
    ask();
    const question = screen.getByRole('alertdialog', { name: 'Delete 3 cookies?' });
    expect(screen.getByRole('dialog')).toContainElement(question);
    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus();
  });

  it('confirms once and closes the question', () => {
    const { onConfirm } = ask();
    fireEvent.click(screen.getByRole('button', { name: 'Delete cookies' }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('cancels on Escape without closing the dialog, and gives focus back', () => {
    const { onConfirm, onClose, opener } = ask();
    fireEvent.keyDown(screen.getByRole('button', { name: 'Cancel' }), { key: 'Escape' });
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    expect(onConfirm).not.toHaveBeenCalled();
    expect(opener).toHaveFocus();
  });
});
