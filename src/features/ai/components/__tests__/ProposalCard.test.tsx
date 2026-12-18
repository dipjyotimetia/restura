import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ProposalCard } from '../ProposalCard';

const input = JSON.stringify({ name: 'Get users', method: 'GET', url: 'https://api/users' });

describe('ProposalCard reject with feedback', () => {
  it('sends the note to onReject', () => {
    const onReject = vi.fn();
    render(
      <ProposalCard
        name="create_request"
        input={input}
        activeRequest={null}
        onApply={() => {}}
        onDismiss={() => {}}
        onReject={onReject}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: /Try another way/ }));
    const send = screen.getByRole('button', { name: 'Send feedback' });
    expect((send as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('What should the agent do instead?'), {
      target: { value: 'Use POST with a JSON body' },
    });
    fireEvent.click(send);
    expect(onReject).toHaveBeenCalledWith('Use POST with a JSON body');
  });

  it('offers no reject option outside an agent run', () => {
    render(
      <ProposalCard
        name="create_request"
        input={input}
        activeRequest={null}
        onApply={() => {}}
        onDismiss={() => {}}
      />
    );
    expect(screen.queryByRole('button', { name: /Try another way/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Dismiss' })).toBeTruthy();
  });

  it('focuses the note, sends it with Ctrl+Enter, and ignores a blank note', () => {
    const onReject = vi.fn();
    render(
      <ProposalCard
        name="create_request"
        input={input}
        activeRequest={null}
        onApply={() => {}}
        onDismiss={() => {}}
        onReject={onReject}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: /Try another way/ }));
    const box = screen.getByLabelText('What should the agent do instead?');
    expect(document.activeElement).toBe(box);
    fireEvent.keyDown(box, { key: 'Enter', ctrlKey: true });
    expect(onReject).not.toHaveBeenCalled();
    fireEvent.keyDown(box, { key: 'Enter' });
    fireEvent.change(box, { target: { value: 'retry with auth' } });
    fireEvent.keyDown(box, { key: 'Enter', metaKey: true });
    expect(onReject).toHaveBeenCalledWith('retry with auth');
  });
});
