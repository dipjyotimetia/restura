import type { GitMergeConflictDetail } from '@shared/git-types';
import { createStructuredMerge } from '@shared/sync/structured-merge';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const toastMock = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }));
vi.mock('sonner', () => ({ toast: toastMock }));

import { GitMergeResolver } from '../GitMergeResolver';

const summary = (id: string, path = `${id}.yml`) => ({
  id,
  path,
  kind: 'request',
  status: 'both-modified',
});

const side = (content?: string, present = true) => ({ present, content });

function detail(
  overrides: Partial<GitMergeConflictDetail> & { id: string }
): GitMergeConflictDetail {
  return {
    path: `${overrides.id}.yml`,
    kind: 'request',
    status: 'both-modified',
    strategy: 'text',
    base: side('base'),
    local: side('local'),
    incoming: side('incoming'),
    ...overrides,
  } as unknown as GitMergeConflictDetail;
}

function setup(props: Partial<Parameters<typeof GitMergeResolver>[0]> = {}) {
  const all = {
    state: { conflicts: [summary('a')] } as never,
    busy: false,
    getConflict: vi.fn(),
    resolveConflict: vi.fn().mockResolvedValue(null),
    onBusyChange: vi.fn(),
    ...props,
  };
  const view = render(<GitMergeResolver {...all} />);
  return { ...all, ...view };
}

beforeEach(() => {
  toastMock.error.mockReset();
  toastMock.success.mockReset();
});

describe('GitMergeResolver loading', () => {
  it('uses the Git wording by default and custom wording when given', () => {
    const { rerender, getConflict, resolveConflict, onBusyChange } = setup();
    expect(screen.getByText('Merge interrupted')).toBeInTheDocument();
    rerender(
      <GitMergeResolver
        state={{ conflicts: [] }}
        title="Folder conflicts"
        description="Pick a side"
        busy={false}
        getConflict={getConflict}
        resolveConflict={resolveConflict}
        onBusyChange={onBusyChange}
      />
    );
    expect(screen.getByText('Folder conflicts')).toBeInTheDocument();
    expect(screen.getByText('Pick a side')).toBeInTheDocument();
  });

  it.each([
    ['a string error', () => Promise.resolve('gone'), 'Unable to read conflict: gone'],
    ['a thrown Error', () => Promise.reject(new Error('ipc')), 'Unable to read conflict: ipc'],
    ['a thrown non-Error', () => Promise.reject('raw'), 'Unable to read conflict: raw'],
  ])('reports %s and re-enables the list', async (_label, impl, message) => {
    setup({ getConflict: vi.fn(impl) });
    const button = screen.getByRole('button', { name: 'Resolve a.yml' });
    await userEvent.click(button);
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith(message));
    expect(button).toBeEnabled();
  });

  it('drops the open file once it leaves the conflict list', async () => {
    const props = setup({ getConflict: vi.fn().mockResolvedValue(detail({ id: 'a' })) });
    await userEvent.click(screen.getByRole('button', { name: 'Resolve a.yml' }));
    expect(await screen.findByLabelText('Resolved result')).toHaveValue('local');
    props.rerender(
      <GitMergeResolver
        state={{ conflicts: [summary('b')] as never }}
        busy={false}
        getConflict={props.getConflict}
        resolveConflict={props.resolveConflict}
        onBusyChange={props.onBusyChange}
      />
    );
    await waitFor(() => expect(screen.queryByLabelText('Resolved result')).toBeNull());
    expect(screen.getByText(/Select a conflicted file/)).toBeInTheDocument();
  });
});

describe('GitMergeResolver editors', () => {
  it('explains an unsupported submodule conflict', async () => {
    setup({
      getConflict: vi.fn().mockResolvedValue(detail({ id: 'a', strategy: 'unsupported' } as never)),
    });
    await userEvent.click(screen.getByRole('button', { name: 'Resolve a.yml' }));
    expect(await screen.findByText(/Resolve this submodule with Git/)).toBeInTheDocument();
  });

  it('offers whole-file choices and disables missing stages', async () => {
    const props = setup({
      getConflict: vi
        .fn()
        .mockResolvedValue(
          detail({ id: 'a', strategy: 'choice-only', base: side(undefined, false) } as never)
        ),
    });
    await userEvent.click(screen.getByRole('button', { name: 'Resolve a.yml' }));
    expect(await screen.findByRole('button', { name: 'Use base file' })).toBeDisabled();
    await userEvent.click(screen.getByRole('button', { name: 'Use incoming file' }));
    expect(props.resolveConflict).toHaveBeenCalledWith({
      conflictId: 'a',
      kind: 'choice',
      choice: 'incoming',
    });
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith('Conflict resolved'));
    expect(props.onBusyChange).toHaveBeenNthCalledWith(1, true);
    expect(props.onBusyChange).toHaveBeenLastCalledWith(false);
  });

  it.each([
    [true, true, /^This request file cannot be edited safely here/],
    [true, false, /^Deleted in the incoming version and changed locally\./],
    [false, true, /^Deleted locally and changed in the incoming version\./],
  ])('says what happened to a whole file (local %s, incoming %s)', async (here, there, text) => {
    setup({
      getConflict: vi.fn().mockResolvedValue(
        detail({
          id: 'a',
          strategy: 'choice-only',
          local: side('l', here),
          incoming: side('i', there),
        } as never)
      ),
    });
    await userEvent.click(screen.getByRole('button', { name: 'Resolve a.yml' }));
    expect(await screen.findByText(text)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Use local file' }).matches(':disabled')).toBe(!here);
  });

  it('shows deleted and preview-less sides, and prefers the proposed content', async () => {
    setup({
      getConflict: vi.fn().mockResolvedValue(
        detail({
          id: 'a',
          base: side(undefined, false),
          local: side(undefined, true),
          proposedContent: 'proposed',
        } as never)
      ),
    });
    await userEvent.click(screen.getByRole('button', { name: 'Resolve a.yml' }));
    expect(await screen.findByLabelText('Resolved result')).toHaveValue('proposed');
    expect(screen.getByText('(deleted)')).toBeInTheDocument();
    expect(screen.getByText('(no preview)')).toBeInTheDocument();
  });

  it.each([
    ['local', 'Deleted locally and changed in the incoming version.'],
    ['incoming', 'Deleted in the incoming version and changed locally.'],
  ] as const)('a text file deleted on the %s side can be deleted for good', async (side, text) => {
    const { resolveConflict } = setup({
      getConflict: vi.fn().mockResolvedValue(detail({ id: 'a', [side]: { present: false } })),
    });
    await userEvent.click(screen.getByRole('button', { name: 'Resolve a.yml' }));
    expect(await screen.findByText(new RegExp(text))).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Delete file' }));
    expect(resolveConflict).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'choice', choice: 'delete' })
    );
  });

  it('starts empty when there is no local text', async () => {
    setup({
      getConflict: vi
        .fn()
        .mockResolvedValue(detail({ id: 'a', local: side(undefined, false) } as never)),
    });
    await userEvent.click(screen.getByRole('button', { name: 'Resolve a.yml' }));
    expect(await screen.findByLabelText('Resolved result')).toHaveValue('');
  });

  it.each([
    ['an error string', () => Promise.resolve('locked'), 'Resolve failed: locked'],
    ['a thrown Error', () => Promise.reject(new Error('io')), 'Resolve failed: io'],
    ['a thrown non-Error', () => Promise.reject(7), 'Resolve failed: 7'],
  ])('keeps the file open on %s', async (_label, impl, message) => {
    const props = setup({
      getConflict: vi.fn().mockResolvedValue(detail({ id: 'a' })),
      resolveConflict: vi.fn(impl),
    });
    await userEvent.click(screen.getByRole('button', { name: 'Resolve a.yml' }));
    const textarea = await screen.findByLabelText('Resolved result');
    await userEvent.clear(textarea);
    await userEvent.type(textarea, 'merged');
    await userEvent.click(screen.getByRole('button', { name: 'Resolve file' }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith(message));
    expect(props.resolveConflict).toHaveBeenCalledWith({
      conflictId: 'a',
      kind: 'content',
      content: 'merged',
    });
    expect(screen.getByLabelText('Resolved result')).toBeInTheDocument();
    expect(props.onBusyChange).toHaveBeenLastCalledWith(false);
  });

  it('falls back to the text editor when a structured file has no merge', async () => {
    setup({
      getConflict: vi.fn().mockResolvedValue(detail({ id: 'a', strategy: 'structured' } as never)),
    });
    await userEvent.click(screen.getByRole('button', { name: 'Resolve a.yml' }));
    expect(await screen.findByLabelText('Resolved result')).toBeInTheDocument();
  });

  it('builds the resolved structured file from per-path choices', async () => {
    const structured = createStructuredMerge(
      { name: 'base', seq: 1 },
      { name: 'local', seq: 2 },
      { name: 'incoming', seq: { n: 3 } }
    );
    const props = setup({
      getConflict: vi
        .fn()
        .mockResolvedValue(detail({ id: 'a', strategy: 'structured', structured } as never)),
    });
    await userEvent.click(screen.getByRole('button', { name: 'Resolve a.yml' }));
    const resolve = await screen.findByRole('button', { name: 'Resolve file' });
    expect(screen.getByLabelText('Resolved file content')).toHaveValue('');
    // Non-string values are shown as JSON.
    expect(screen.getByRole('button', { name: 'Use incoming for /seq' })).toHaveTextContent(
      '"n": 3'
    );
    await userEvent.click(screen.getByRole('button', { name: 'Use incoming for /name' }));
    expect(resolve).toBeDisabled();
    expect(screen.getByLabelText('Resolved file content')).toHaveValue('');
    await userEvent.click(screen.getByRole('button', { name: 'Use base for /seq' }));
    expect(resolve).toBeEnabled();
    const content = (screen.getByLabelText('Resolved file content') as HTMLTextAreaElement).value;
    expect(content).toMatch(/name: "?incoming"?/);
    expect(content).toMatch(/seq: 1/);
    await userEvent.click(resolve);
    expect(props.resolveConflict).toHaveBeenCalledWith({
      conflictId: 'a',
      kind: 'content',
      content,
    });
  });

  it('labels a root-level structured conflict as / and marks missing sides', async () => {
    const structured = createStructuredMerge('base', 'local', 'incoming');
    setup({
      getConflict: vi
        .fn()
        .mockResolvedValue(
          detail({ id: 'a', strategy: 'structured', structured, proposedContent: 'p' } as never)
        ),
    });
    await userEvent.click(screen.getByRole('button', { name: 'Resolve a.yml' }));
    expect(await screen.findByRole('button', { name: 'Remove /' })).toBeInTheDocument();
    expect(screen.getByLabelText('Resolved file content')).toHaveValue('p');
  });

  it('disables a side the merge does not have', async () => {
    const structured = createStructuredMerge({ docs: 'b' }, {}, { docs: 'i' });
    setup({
      getConflict: vi
        .fn()
        .mockResolvedValue(detail({ id: 'a', strategy: 'structured', structured } as never)),
    });
    await userEvent.click(screen.getByRole('button', { name: 'Resolve a.yml' }));
    const local = await screen.findByRole('button', { name: 'Use local for /docs' });
    expect(local).toBeDisabled();
    expect(local).toHaveTextContent('(missing)');
  });
});
