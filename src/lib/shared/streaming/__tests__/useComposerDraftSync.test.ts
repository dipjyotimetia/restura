import { act, renderHook } from '@testing-library/react';
import { StrictMode, useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { useComposerDraftSync } from '../useComposerDraftSync';

function setup(drafts: Map<string, string>, connectionId: string, reactStrictMode = false) {
  const save = vi.fn((id: string, draft: string) => void drafts.set(id, draft));
  const view = renderHook(
    ({ id }: { id: string }) => {
      const [text, setText] = useState('initial');
      useComposerDraftSync(
        id,
        text,
        (key) => (key ? drafts.get(key) : undefined),
        save,
        setText,
        'default'
      );
      return { text, setText };
    },
    {
      initialProps: { id: connectionId },
      ...(reactStrictMode ? { wrapper: StrictMode } : {}),
    }
  );
  return { ...view, save };
}

describe('useComposerDraftSync', () => {
  it('shows the stored draft of the new connection and keeps the old one', () => {
    const drafts = new Map([['b', 'draft b']]);
    const { result, rerender } = setup(drafts, 'a');
    expect(result.current.text).toBe('default');

    act(() => result.current.setText('typed in a'));
    expect(drafts.get('a')).toBe('typed in a');

    rerender({ id: 'b' });
    expect(result.current.text).toBe('draft b');
    expect(drafts).toEqual(
      new Map([
        ['b', 'draft b'],
        ['a', 'typed in a'],
      ])
    );
  });

  it('never mirrors text that predates the draft when StrictMode re-runs the effects', () => {
    const drafts = new Map([['a', 'draft a']]);
    const { result, save } = setup(drafts, 'a', true);
    expect(result.current.text).toBe('draft a');
    expect(save).not.toHaveBeenCalledWith('a', 'initial');
  });
});
