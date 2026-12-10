import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { PrimaryAction } from './PrimaryAction';

describe('PrimaryAction disabledReason', () => {
  it('explains why the idle action is disabled', () => {
    render(
      <PrimaryAction
        state="idle"
        label="Send"
        onAction={() => {}}
        disabled
        disabledReason="Enter a URL to send"
      />
    );
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
    expect(screen.getByTitle('Enter a URL to send')).toBeInTheDocument();
  });

  it('adds no hint when enabled', () => {
    render(<PrimaryAction state="idle" label="Send" onAction={() => {}} disabledReason="nope" />);
    expect(screen.queryByTitle('nope')).toBeNull();
  });
});
