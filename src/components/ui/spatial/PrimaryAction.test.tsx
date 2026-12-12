import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { PrimaryAction } from './PrimaryAction';

describe('PrimaryAction disabledReason', () => {
  it('explains why the idle action is disabled, to keyboard and screen-reader users too', async () => {
    const onAction = vi.fn();
    render(
      <PrimaryAction
        state="idle"
        label="Send"
        onAction={onAction}
        disabled
        disabledReason="Enter a URL to send"
      />
    );
    const button = screen.getByRole('button', { name: 'Send' });
    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(button).toHaveAccessibleDescription('Enter a URL to send');
    expect(button).toHaveAttribute('title', 'Enter a URL to send');

    await userEvent.tab();
    expect(button).toHaveFocus();
    await userEvent.click(button);
    await userEvent.keyboard('{Enter}');
    expect(onAction).not.toHaveBeenCalled();
  });

  it('keeps the same button when the reason goes away', () => {
    const { rerender } = render(
      <PrimaryAction state="idle" label="Send" onAction={() => {}} disabled disabledReason="x" />
    );
    const before = screen.getByRole('button', { name: 'Send' });
    rerender(<PrimaryAction state="idle" label="Send" onAction={() => {}} disabledReason="x" />);
    const after = screen.getByRole('button', { name: 'Send' });
    expect(after).toBe(before);
    expect(after).not.toHaveAttribute('aria-disabled');
    expect(after).not.toHaveAccessibleDescription();
  });

  it('stays natively disabled when no reason is given', () => {
    render(<PrimaryAction state="idle" label="Send" onAction={() => {}} disabled />);
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
  });

  it('adds no hint when enabled', () => {
    render(<PrimaryAction state="idle" label="Send" onAction={() => {}} disabledReason="nope" />);
    expect(screen.queryByTitle('nope')).toBeNull();
  });
});
