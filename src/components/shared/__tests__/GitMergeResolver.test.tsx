import type { GitMergeConflictDetail } from '@shared/git-types';
import { createStructuredMerge } from '@shared/sync/structured-merge';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { GitMergeResolver } from '../GitMergeResolver';

describe('GitMergeResolver structured conflicts', () => {
  it('offers Remove for a modify/delete conflict and resolves the file', async () => {
    const user = userEvent.setup();
    // Local removed `docs`; incoming modified it.
    const structured = createStructuredMerge({ docs: 'base' }, {}, { docs: 'incoming change' });
    const detail: GitMergeConflictDetail = {
      id: 'c1',
      path: 'collection.yml',
      kind: 'collection',
      status: 'both-modified',
      strategy: 'structured',
      base: { present: true },
      local: { present: true },
      incoming: { present: true },
      proposedContent: '',
      structured,
    } as unknown as GitMergeConflictDetail;
    const resolveConflict = vi.fn().mockResolvedValue(null);

    render(
      <GitMergeResolver
        state={
          {
            phase: 'conflicted',
            conflicts: [{ id: 'c1', path: 'collection.yml', kind: 'collection', status: 'x' }],
          } as never
        }
        busy={false}
        getConflict={async () => detail}
        resolveConflict={resolveConflict}
        onBusyChange={vi.fn()}
      />
    );

    await user.click(screen.getByRole('button', { name: 'Resolve collection.yml' }));
    const resolve = await screen.findByRole('button', { name: 'Resolve file' });
    expect(resolve).toBeDisabled();

    await user.click(screen.getByRole('button', { name: 'Remove /docs' }));
    expect(resolve).toBeEnabled();
    await user.click(resolve);

    expect(resolveConflict).toHaveBeenCalledWith(
      expect.objectContaining({ conflictId: 'c1', kind: 'content' })
    );
  });
});
