import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  addEditorAction,
  disposeRetainedMonacoModelsForOwner,
  retainMonacoModel,
  syncEditorModelValue,
} from '../monacoModelLifecycle';

function createModel() {
  return { dispose: vi.fn() };
}

describe('monacoModelLifecycle', () => {
  afterEach(() => {
    disposeRetainedMonacoModelsForOwner('tab-a');
    disposeRetainedMonacoModelsForOwner('tab-b');
  });

  it('disposes every model owned by a closed tab and leaves other tabs intact', () => {
    const body = createModel();
    const response = createModel();
    const otherTab = createModel();
    retainMonacoModel('tab-a', 'tab-a-body', body as never);
    retainMonacoModel('tab-a', 'tab-a-response', response as never);
    retainMonacoModel('tab-b', 'tab-b-body', otherTab as never);

    disposeRetainedMonacoModelsForOwner('tab-a');

    expect(body.dispose).toHaveBeenCalledOnce();
    expect(response.dispose).toHaveBeenCalledOnce();
    expect(otherTab.dispose).not.toHaveBeenCalled();
  });

  it('releases a stale model when the same owner path receives a replacement', () => {
    const stale = createModel();
    const replacement = createModel();
    retainMonacoModel('tab-a', 'tab-a-body', stale as never);
    retainMonacoModel('tab-a', 'tab-a-body', replacement as never);

    expect(stale.dispose).toHaveBeenCalledOnce();

    disposeRetainedMonacoModelsForOwner('tab-a');

    expect(replacement.dispose).toHaveBeenCalledOnce();
  });
});

describe('syncEditorModelValue', () => {
  function createEditor(text: string, viewState: object | null = { line: 1 }) {
    let value = text;
    const model = {
      getValue: () => value,
      setValue: vi.fn((next: string) => {
        value = next;
      }),
      getFullModelRange: () => 'all',
      pushStackElement: vi.fn(),
      pushEditOperations: vi.fn((_before: unknown, [edit]: { text: string }[]) => {
        value = edit?.text ?? value;
      }),
    };
    const editor = {
      getModel: () => model,
      saveViewState: () => viewState,
      restoreViewState: vi.fn(),
    };
    return { editor, model, sync: syncEditorModelValue.bind(null, editor as never) };
  }

  it('updates as an undoable edit and keeps the cursor and scroll', () => {
    const { editor, model, sync } = createEditor('old');
    sync('new', false);
    expect(model.getValue()).toBe('new');
    expect(model.setValue).not.toHaveBeenCalled();
    expect(model.pushStackElement).toHaveBeenCalledTimes(2);
    expect(editor.restoreViewState).toHaveBeenCalledWith({ line: 1 });
  });

  it('updates an editor that has no view state yet', () => {
    const { editor, model, sync } = createEditor('old', null);
    sync('new', false);
    expect(model.getValue()).toBe('new');
    expect(editor.restoreViewState).not.toHaveBeenCalled();
  });

  it('replaces read-only text without an undo step', () => {
    const { model, sync } = createEditor('old');
    sync('new', true);
    expect(model.getValue()).toBe('new');
    expect(model.pushEditOperations).not.toHaveBeenCalled();
  });

  it('leaves text alone that differs only in line endings', () => {
    const { model, sync } = createEditor('a\nb');
    sync('a\r\nb', false);
    expect(model.getValue()).toBe('a\nb');
    expect(() => syncEditorModelValue({ getModel: () => null } as never, 'x', false)).not.toThrow();
  });
});

describe('addEditorAction', () => {
  it('takes the action out of Monaco when its editor is disposed, not before', () => {
    const dispose = vi.fn();
    let onDispose: (() => void) | undefined;
    const editor = {
      addAction: vi.fn(() => ({ dispose })),
      onDidDispose: (listener: () => void) => {
        onDispose = listener;
      },
    };
    const action = { id: 'x', label: 'X', run: () => {} };
    addEditorAction(editor as never, action);
    expect(editor.addAction).toHaveBeenCalledWith(action);
    expect(dispose).not.toHaveBeenCalled();
    onDispose?.();
    expect(dispose).toHaveBeenCalledOnce();
  });
});
