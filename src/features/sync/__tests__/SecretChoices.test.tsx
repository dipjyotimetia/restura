import type { Collection } from '@shared/types';
import { fireEvent, render, screen, within } from '@testing-library/react';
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
  { id: '/request:Login#0', kind: 'item' as const, label: 'Login', blanks: [] },
  { id: '/removed:request:Old#0', kind: 'removed' as const, label: 'Old', blanks: [] },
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

  it('groups each item in its own labelled radiogroup with an escaped radio name', () => {
    const twins = [
      { id: '/folder:a/request:b#0', kind: 'item' as const, label: 'Login', blanks: [] },
      {
        id: '/folder:a%2Frequest%3Ab#0',
        kind: 'item' as const,
        label: 'Login',
        blanks: [],
      },
    ];
    render(<SecretConflictChoices conflicts={twins} onApply={vi.fn()} />);
    const groups = screen.getAllByRole('radiogroup', { name: 'Choice for Login' });
    expect(groups).toHaveLength(2);
    const [first, second] = groups.map((g) => within(g).getAllByRole('radio'));
    expect(first?.map((r) => r.getAttribute('name'))).toEqual([
      encodeURIComponent('/folder:a/request:b#0'),
      encodeURIComponent('/folder:a/request:b#0'),
    ]);
    expect(second?.[0]?.getAttribute('name')).toBe(encodeURIComponent('/folder:a%2Frequest%3Ab#0'));
    fireEvent.click(first?.[1] as HTMLElement);
    fireEvent.click(second?.[0] as HTMLElement);
    expect(first?.[1]).toBeChecked();
    expect(second?.[0]).toBeChecked();
  });

  it('says what each choice costs: which secrets, or whose changes', () => {
    const lost = { ...conflicts[0], id: 'x', label: 'Pay', blanks: ['auth.bearer.token'] };
    render(<SecretConflictChoices conflicts={[...conflicts, lost as never]} onApply={vi.fn()} />);
    const choices = (label: string) =>
      screen.getByRole('radiogroup', { name: `Choice for ${label}` }).textContent;
    expect(choices('Login')).toBe(
      'Take remote (your secrets stay)Keep local (undoes the remote change)'
    );
    expect(choices('Pay')).toContain('Take remote (enter again: auth.bearer.token)');
    expect(choices('Old')).toBe('Accept removalKeep local copy');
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
