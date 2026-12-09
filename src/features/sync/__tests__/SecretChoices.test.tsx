import type { Collection } from '@shared/types';
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useCollectionStore } from '@/store/useCollectionStore';
import { useSyncStore } from '@/store/useSyncStore';
import { BlankedSecretsNotice } from '../BlankedSecretsNotice';
import { SecretConflictChoices } from '../SecretConflictChoices';

const opened = vi.hoisted(() => [] as string[]);
vi.mock('@/features/collections/lib/openCollectionItem', () => ({
  openCollectionItem: (item: { id: string }) => {
    opened.push(item.id);
    return true;
  },
}));

const conflicts = [
  { id: '/request:Login#0', kind: 'item' as const, label: 'Login' },
  { id: '/removed:request:Old#0', kind: 'removed' as const, label: 'Old' },
];

describe('secret conflict choices (D1)', () => {
  it('lets the user choose per item and applies once every item has a choice', () => {
    const onApply = vi.fn();
    render(<SecretConflictChoices conflicts={conflicts} onApply={onApply} />);
    const apply = screen.getByRole('button', { name: 'Apply choices' });
    expect(apply).toBeDisabled();
    fireEvent.click(screen.getByRole('radio', { name: 'Take remote for Login' }));
    expect(apply).toBeDisabled();
    fireEvent.click(screen.getByRole('radio', { name: 'Keep local copy of Old' }));
    fireEvent.click(apply);
    expect(onApply).toHaveBeenCalledWith({
      '/request:Login#0': 'remote',
      '/removed:request:Old#0': 'local',
    });
  });

  it('offers keep-all and take-all', () => {
    const onApply = vi.fn();
    render(<SecretConflictChoices conflicts={conflicts} onApply={onApply} />);
    fireEvent.click(screen.getByRole('button', { name: 'Take all remote' }));
    expect(onApply).toHaveBeenLastCalledWith({
      '/request:Login#0': 'remote',
      '/removed:request:Old#0': 'remote',
    });
    fireEvent.click(screen.getByRole('button', { name: 'Keep all local' }));
    expect(onApply).toHaveBeenLastCalledWith({
      '/request:Login#0': 'local',
      '/removed:request:Old#0': 'local',
    });
  });
});

describe('blanked secrets notice (D2)', () => {
  beforeEach(() => {
    opened.length = 0;
    useCollectionStore.setState({
      collections: [
        {
          id: 'col-1',
          name: 'Team',
          items: [
            {
              id: 'r1',
              name: 'Login',
              type: 'request',
              request: { id: 'r1', name: 'Login', type: 'http', method: 'GET', url: 'x' },
            },
          ],
        } as unknown as Collection,
      ],
    } as never);
    useSyncStore.setState({
      blankedSecrets: {
        'col-1': [{ itemId: 'r1', kind: 'item', label: 'Login', fields: ['auth.basic.password'] }],
      },
    });
  });

  it('lists each request and field, opens the request, and stays until dismissed', () => {
    render(<BlankedSecretsNotice />);
    expect(screen.getByRole('status')).toHaveTextContent('auth.basic.password');
    fireEvent.click(screen.getByRole('button', { name: 'Open Login' }));
    expect(opened).toEqual(['r1']);
    expect(screen.getByRole('status')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByRole('status')).toBeNull();
  });
});
