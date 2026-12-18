import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { FollowUpComposer, followUpLabel } from '../PlaygroundExtras';

describe('followUpLabel', () => {
  it('says what each model receives', () => {
    expect(followUpLabel(0, 1)).toBe('Follow-up to 1 model');
    expect(followUpLabel(2, 2)).toBe('Tool result to 2 models');
    expect(followUpLabel(1, 3)).toBe('Tool result to 1 model, follow-up to 2 models');
  });
});

describe('FollowUpComposer', () => {
  it('keeps its Cmd/Ctrl+Enter from reaching the page-wide run shortcut', () => {
    const onSend = vi.fn();
    const outer = vi.fn();
    window.addEventListener('keydown', outer);
    render(<FollowUpComposer toolCallers={0} modelCount={1} onSend={onSend} />);
    const box = screen.getByLabelText('Follow-up to 1 model');
    fireEvent.change(box, { target: { value: 'more' } });
    fireEvent.keyDown(box, { key: 'Enter', ctrlKey: true });
    expect(onSend).toHaveBeenCalledWith('more', []);
    expect(outer).not.toHaveBeenCalled();
    window.removeEventListener('keydown', outer);
  });
});
