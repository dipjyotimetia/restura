import type { Collection } from '@shared/types';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useSyncStore } from '@/store/useSyncStore';
import { S3SyncStatus } from '../S3SyncStatus';

const cancelled = vi.hoisted(() => [] as string[]);
vi.mock('../s3SyncService', () => ({
  cancelSync: (id: string) => {
    cancelled.push(id);
    return true;
  },
  hasSessionCredentials: () => true,
  resolveApplyConflicts: vi.fn(),
  syncNow: vi.fn(),
  unbindCollection: vi.fn(),
}));

describe('bucket sync status', () => {
  it('offers Cancel while a sync is running', () => {
    useSyncStore.setState({
      bindings: {
        c1: {
          collectionId: 'c1',
          endpoint: 'https://s3.example.test',
          region: 'us-east-1',
          bucket: 'bkt',
          prefix: 'team',
          addressing: 'path',
          accessKeyId: 'AKID',
          encrypt: false,
        },
      },
      runtime: { c1: { busy: true } },
    });
    render(
      <S3SyncStatus
        collection={{ id: 'c1', name: 'Team', items: [] } as unknown as Collection}
        onUpdateCredentials={vi.fn()}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Cancel sync' }));
    expect(cancelled).toEqual(['c1']);
  });
});
