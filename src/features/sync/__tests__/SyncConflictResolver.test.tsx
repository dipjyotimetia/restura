import type {
  GitConflictResolution,
  GitMergeConflictDetail,
  GitMergeState,
} from '@shared/git-types';
import type { SyncFileConflict } from '@shared/sync/engine';
import type { StructuredMerge } from '@shared/sync/structured-merge';
import { act, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SyncConflictResolver } from '../SyncConflictResolver';

interface ResolverProps {
  state: Extract<GitMergeState, { phase: 'conflicted' }>;
  busy: boolean;
  getConflict: (id: string) => Promise<GitMergeConflictDetail | string>;
  resolveConflict: (resolution: GitConflictResolution) => Promise<string | null>;
}

const captured = vi.hoisted(() => ({ props: [] as unknown[] }));
vi.mock('@/components/shared/GitMergeResolver', () => ({
  GitMergeResolver: (props: unknown) => {
    captured.props.push(props);
    return <div data-testid="resolver" />;
  },
}));

const latest = (): ResolverProps => captured.props.at(-1) as ResolverProps;

const structured = { kind: 'structured' } as unknown as StructuredMerge;

const conflicts: SyncFileConflict[] = [
  {
    path: 'opencollection.yml',
    base: 'b0',
    local: 'l0',
    remote: 'r0',
    remoteSha256: 'rs0',
    localSha256: 'ls0',
    structured,
  },
  {
    path: 'Users/_folder.yaml',
    base: 'b1',
    local: undefined,
    remote: 'r1',
    remoteSha256: 'rs1',
    localSha256: null,
  },
  {
    path: 'Users/Login.yml',
    base: undefined,
    local: 'l2',
    remote: undefined,
    remoteSha256: null,
    localSha256: 'ls2',
  },
];

beforeEach(() => {
  captured.props.length = 0;
});

describe('SyncConflictResolver', () => {
  it('maps each conflict to a git-merge summary with status and OpenCollection kind', () => {
    render(<SyncConflictResolver conflicts={conflicts} onResolved={vi.fn()} />);
    const { state, busy } = latest();
    expect(busy).toBe(false);
    expect(state).toMatchObject({
      phase: 'conflicted',
      branch: 'this device',
      mergeHead: 'bucket',
    });
    expect(state.conflicts.map((c) => [c.path, c.status, c.openCollectionKind])).toEqual([
      ['opencollection.yml', 'both-modified', 'root'],
      ['Users/_folder.yaml', 'deleted-by-local', 'folder'],
      ['Users/Login.yml', 'deleted-by-incoming', 'request'],
    ]);
  });

  it('returns details with structured strategy only when the conflict carries one', async () => {
    render(<SyncConflictResolver conflicts={conflicts} onResolved={vi.fn()} />);
    const root = await latest().getConflict('opencollection.yml');
    expect(root).toMatchObject({
      strategy: 'structured',
      base: { present: true, content: 'b0' },
      local: { present: true, content: 'l0' },
      incoming: { present: true, content: 'r0' },
      structured,
    });
    const login = await latest().getConflict('Users/Login.yml');
    expect(login).toMatchObject({
      strategy: 'choice-only',
      base: { present: false },
      incoming: { present: false },
    });
    expect(login).not.toHaveProperty('structured');
    expect(await latest().getConflict('nope')).toBe('Conflict not found.');
    expect(
      await latest().resolveConflict({ conflictId: 'nope', kind: 'content', content: 'x' })
    ).toBe('Conflict not found.');
  });

  it('collects every answer, bound to the shas it was made against, then calls onResolved once', async () => {
    const onResolved = vi.fn().mockResolvedValue(undefined);
    render(<SyncConflictResolver conflicts={conflicts} onResolved={onResolved} />);

    await act(async () => {
      expect(
        await latest().resolveConflict({
          conflictId: 'opencollection.yml',
          kind: 'content',
          content: 'merged',
        })
      ).toBeNull();
    });
    expect(onResolved).not.toHaveBeenCalled();
    expect(latest().state.conflicts.map((c) => c.path)).toEqual([
      'Users/_folder.yaml',
      'Users/Login.yml',
    ]);

    await act(async () => {
      await latest().resolveConflict({
        conflictId: 'Users/_folder.yaml',
        kind: 'choice',
        choice: 'delete',
      });
    });
    let result: string | null = 'unset';
    await act(async () => {
      result = await latest().resolveConflict({
        conflictId: 'Users/Login.yml',
        kind: 'choice',
        choice: 'local',
      });
    });
    expect(result).toBeNull();
    expect(onResolved).toHaveBeenCalledTimes(1);
    expect(onResolved).toHaveBeenCalledWith({
      'opencollection.yml': { content: 'merged', remoteSha256: 'rs0', localSha256: 'ls0' },
      'Users/_folder.yaml': { content: null, remoteSha256: 'rs1', localSha256: null },
      'Users/Login.yml': { content: 'l2', remoteSha256: null, localSha256: 'ls2' },
    });
    // Nothing left to resolve: the resolver unmounts.
    expect(screen.queryByTestId('resolver')).toBeNull();
  });

  it.each([
    ['base', 'b0'],
    ['local', 'l0'],
    ['incoming', 'r0'],
  ] as const)('a %s choice takes that side', async (choice, expected) => {
    const onResolved = vi.fn().mockResolvedValue(undefined);
    render(
      <SyncConflictResolver
        conflicts={[conflicts[0] as SyncFileConflict]}
        onResolved={onResolved}
      />
    );
    await act(async () => {
      await latest().resolveConflict({ conflictId: 'opencollection.yml', kind: 'choice', choice });
    });
    expect(onResolved.mock.calls[0]?.[0]['opencollection.yml'].content).toBe(expected);
  });

  it('a choice of a missing side resolves to deletion', async () => {
    const onResolved = vi.fn().mockResolvedValue(undefined);
    render(
      <SyncConflictResolver
        conflicts={[conflicts[2] as SyncFileConflict]}
        onResolved={onResolved}
      />
    );
    await act(async () => {
      await latest().resolveConflict({
        conflictId: 'Users/Login.yml',
        kind: 'choice',
        choice: 'base',
      });
    });
    expect(onResolved.mock.calls[0]?.[0]['Users/Login.yml'].content).toBeNull();
  });

  it('reports the sync error message and clears busy when onResolved fails', async () => {
    const onResolved = vi.fn().mockRejectedValue(new Error('bucket unreachable'));
    render(
      <SyncConflictResolver
        conflicts={[conflicts[1] as SyncFileConflict]}
        onResolved={onResolved}
      />
    );
    let result: string | null = null;
    await act(async () => {
      result = await latest().resolveConflict({
        conflictId: 'Users/_folder.yaml',
        kind: 'choice',
        choice: 'incoming',
      });
    });
    expect(result).toBe('bucket unreachable');
  });

  it('uses a generic message for non-Error failures', async () => {
    const onResolved = vi.fn().mockRejectedValue('boom');
    render(
      <SyncConflictResolver
        conflicts={[conflicts[1] as SyncFileConflict]}
        onResolved={onResolved}
      />
    );
    let result: string | null = null;
    await act(async () => {
      result = await latest().resolveConflict({
        conflictId: 'Users/_folder.yaml',
        kind: 'content',
        content: 'x',
      });
    });
    expect(result).toBe('Sync failed.');
  });
});
