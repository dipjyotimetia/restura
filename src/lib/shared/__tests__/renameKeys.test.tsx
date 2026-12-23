import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { handleRenameKeys } from '../renameKeys';

function Row({ onKey, onCommit }: { onKey: () => void; onCommit?: () => void }) {
  const [renaming, setRenaming] = useState(true);
  return (
    <fieldset onKeyDown={onKey}>
      {renaming ? (
        <input
          aria-label="Rename"
          onKeyDown={(e) =>
            handleRenameKeys(e, {
              commit: () => {
                setRenaming(false);
                onCommit?.();
              },
              cancel: () => setRenaming(false),
              focusTarget: () => screen.queryByRole('button', { name: 'Row' }),
            })
          }
        />
      ) : (
        <button type="button">Row</button>
      )}
      <button type="button">Other</button>
    </fieldset>
  );
}

describe('handleRenameKeys', () => {
  it.each(['Enter', 'Escape'])(
    '%s closes the field and keeps focus on the renamed row',
    async (key) => {
      const onKey = vi.fn();
      render(<Row onKey={onKey} />);
      const input = screen.getByLabelText('Rename');
      input.focus();
      fireEvent.keyDown(input, { key: 'a' });
      expect(input).toHaveFocus();
      fireEvent.keyDown(input, { key });
      await waitFor(() => expect(screen.getByRole('button', { name: 'Row' })).toHaveFocus());
      expect(onKey).not.toHaveBeenCalled();
    }
  );

  it('leaves focus alone when something else took it', async () => {
    render(<Row onKey={vi.fn()} onCommit={() => screen.getByText('Other').focus()} />);
    fireEvent.keyDown(screen.getByLabelText('Rename'), { key: 'Enter' });
    await new Promise((resolve) => requestAnimationFrame(resolve));
    expect(screen.getByText('Other')).toHaveFocus();
  });
});
