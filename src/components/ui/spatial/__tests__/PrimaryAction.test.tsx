import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ConnectionStatusBadge, connectionStatusPresentation } from '../ConnectionBadge';
import { PrimaryAction } from '../PrimaryAction';

describe('PrimaryAction', () => {
  it('fires onAction when idle and shows the verb + shortcut', () => {
    const onAction = vi.fn();
    render(<PrimaryAction state="idle" label="Invoke" shortcut="⌘↵" onAction={onAction} />);
    const btn = screen.getByRole('button', { name: 'Invoke' });
    expect(btn.getAttribute('data-state')).toBe('idle');
    expect(btn.textContent).toContain('⌘↵');
    fireEvent.click(btn);
    expect(onAction).toHaveBeenCalledOnce();
  });

  it('busy with onCancel is an enabled Cancel button', () => {
    const onCancel = vi.fn();
    render(<PrimaryAction state="busy" label="Invoke" onAction={vi.fn()} onCancel={onCancel} />);
    const btn = screen.getByRole('button', { name: 'Cancel' });
    expect((btn as HTMLButtonElement).disabled).toBe(false);
    expect(btn.getAttribute('aria-busy')).toBe('true');
    fireEvent.click(btn);
    expect(onCancel).toHaveBeenCalledOnce();
  });

  it('busy without onCancel is disabled and shows busyLabel', () => {
    render(
      <PrimaryAction state="busy" label="Connect" busyLabel="Connecting…" onAction={vi.fn()} />
    );
    const btn = screen.getByRole('button', { name: 'Connecting…' });
    expect((btn as HTMLButtonElement).disabled).toBe(true);
  });

  it('live renders Disconnect and never honours the idle disabled flag', () => {
    const onDisconnect = vi.fn();
    render(
      <PrimaryAction
        state="live"
        label="Connect"
        disabled
        onAction={vi.fn()}
        onDisconnect={onDisconnect}
      />
    );
    const btn = screen.getByRole('button', { name: 'Disconnect' });
    expect((btn as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(btn);
    expect(onDisconnect).toHaveBeenCalledOnce();
  });
});

describe('connectionStatusPresentation', () => {
  it('uses sentence-case labels and semantic tones', () => {
    expect(connectionStatusPresentation('connected')).toEqual({
      label: 'Connected',
      tone: 'success',
    });
    expect(connectionStatusPresentation('disconnected')).toEqual({
      label: 'Disconnected',
      tone: 'neutral',
    });
    expect(connectionStatusPresentation('error')).toEqual({ label: 'Error', tone: 'danger' });
    expect(connectionStatusPresentation('reconnecting', { attempt: 2, maxAttempts: 5 })).toEqual({
      label: 'Reconnecting (2/5)',
      tone: 'warning',
    });
  });

  it('ConnectionStatusBadge is not a live region (announcements are owned by the hook)', () => {
    render(<ConnectionStatusBadge status="connecting" data-testid="b" />);
    const b = screen.getByTestId('b');
    expect(b.textContent).toContain('Connecting');
    expect(b.getAttribute('aria-live')).toBeNull();
    expect(b.getAttribute('data-status')).toBe('connecting');
  });
});
