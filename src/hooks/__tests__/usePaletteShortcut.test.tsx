import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { usePaletteShortcut } from '../usePaletteShortcut';

function Editor({ onPalette, onKeyDown }: { onPalette: () => void; onKeyDown: () => void }) {
  usePaletteShortcut(onPalette);
  return <textarea aria-label="Body" onKeyDown={onKeyDown} />;
}

describe('usePaletteShortcut', () => {
  it('takes Ctrl+K before a focused code editor sees it', () => {
    const [onPalette, onKeyDown] = [vi.fn(), vi.fn()];
    const { unmount } = render(<Editor onPalette={onPalette} onKeyDown={onKeyDown} />);
    const editor = screen.getByLabelText('Body');
    expect(fireEvent.keyDown(editor, { key: 'k', code: 'KeyK', ctrlKey: true })).toBe(false);
    expect(onPalette).toHaveBeenCalledOnce();
    expect(onKeyDown).not.toHaveBeenCalled();

    fireEvent.keyDown(editor, { key: 'k', code: 'KeyK' });
    expect(onKeyDown).toHaveBeenCalledOnce();
    unmount();
    fireEvent.keyDown(document.body, { key: 'k', ctrlKey: true });
    expect(onPalette).toHaveBeenCalledOnce();
  });
});
