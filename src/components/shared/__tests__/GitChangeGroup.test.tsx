import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { GitChangeGroup } from '../GitChangeGroup';

const show = (title: string, paths: string[], busy = false, merging = false) => {
  const props = { onAction: vi.fn(), onDiff: vi.fn(), onDiscard: vi.fn() };
  const files = paths.map((path) => ({ path, staged: ' ', unstaged: 'M' }));
  const view = render(
    <GitChangeGroup title={title} files={files} busy={busy} merging={merging} {...props} />
  );
  return { ...props, ...view };
};
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

describe('GitChangeGroup', () => {
  it.each([
    ['Staged', 'Unstage', 'unstage', true],
    ['Changes', 'Stage', 'stage', false],
  ])('moves the %s files, one or all', (title, label, action, staged) => {
    const { onAction, onDiff, onDiscard } = show(title, ['a.yml', 'b.yml']);
    click(`${label} all`);
    expect(onAction).toHaveBeenLastCalledWith(action, ['a.yml', 'b.yml']);
    fireEvent.click(screen.getAllByRole('button', { name: label })[1] as HTMLElement);
    expect(onAction).toHaveBeenLastCalledWith(action, ['b.yml']);
    click('a.yml');
    expect(onDiff).toHaveBeenCalledWith('a.yml', staged);
    fireEvent.click(screen.getAllByRole('button', { name: 'Discard' })[0] as HTMLElement);
    expect(onDiscard).toHaveBeenCalledWith('a.yml');
  });

  it('during a merge offers only staging: the rest would drop the other side', () => {
    const { unmount } = show('Staged', ['a.yml', 'b.yml'], false, true);
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['a.yml', 'b.yml']);
    unmount();
    show('Changes', ['a.yml'], false, true);
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['a.yml', 'Stage']);
  });

  it('shows nothing without files, and no "all" action for a single one', () => {
    expect(show('Staged', []).container).toBeEmptyDOMElement();
    show('Staged', ['a.yml'], true);
    expect(screen.queryByRole('button', { name: 'Unstage all' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Unstage' })).toBeDisabled();
  });
});
