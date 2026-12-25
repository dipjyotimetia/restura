import { act, render } from '@testing-library/react';
import { useEffect } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  editorProps: null as {
    beforeMount: (monaco: unknown) => void;
    onMount: (editor: unknown, monaco: unknown) => void;
    onChange: (value: string | undefined) => void;
  } | null,
  /** What the library does in a passive effect when `path` changes: swap the model. */
  onPath: null as ((path: string) => void) | null,
  registerGraphQLLanguage: vi.fn(),
  findVariableTokens: vi.fn(() => []),
}));

vi.mock('@monaco-editor/react', () => ({
  default: (props: NonNullable<typeof mocks.editorProps> & { path?: string }) => {
    mocks.editorProps = props;
    useEffect(() => {
      if (props.path) mocks.onPath?.(props.path);
    }, [props.path]);
    return <div data-testid="monaco-editor" />;
  },
}));

vi.mock('next-themes', () => ({ useTheme: () => ({ theme: 'dark' }) }));
vi.mock('@/lib/shared/monaco-setup', () => ({ jsonDefaults: {} }));
vi.mock('@/lib/shared/variableTokens', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/shared/variableTokens')>()),
  findVariableTokens: mocks.findVariableTokens,
}));
vi.mock('@/features/graphql/lib/monacoGraphql', () => ({
  registerGraphQLLanguage: mocks.registerGraphQLLanguage,
}));

import CodeEditor from '../CodeEditor';

const QUERY = 'query { ping }';

describe('CodeEditor Monaco lifecycle', () => {
  beforeEach(() => {
    mocks.editorProps = null;
    mocks.onPath = null;
    mocks.registerGraphQLLanguage.mockReset();
    mocks.findVariableTokens.mockReset();
    mocks.findVariableTokens.mockReturnValue([]);
  });

  it('registers GraphQL before mount and reports each active path model', () => {
    const firstModel = { uri: { toString: () => 'inmemory://first' }, getValue: () => QUERY };
    const secondModel = { uri: { toString: () => 'inmemory://second' }, getValue: () => QUERY };
    let model = firstModel;
    let onDidChangeModel: (() => void) | undefined;
    const editor = {
      getModel: () => model,
      updateOptions: vi.fn(),
      layout: vi.fn(),
      onDidChangeModelContent: () => ({ dispose: vi.fn() }),
      onDidChangeModel: (listener: () => void) => {
        onDidChangeModel = listener;
        return { dispose: vi.fn() };
      },
      getAction: () => undefined,
    };
    const onModelChange = vi.fn();
    const monaco = { Range: class {} };

    render(<CodeEditor value={QUERY} language="graphql" onModelChange={onModelChange} />);

    act(() => {
      mocks.editorProps?.beforeMount(monaco);
      mocks.editorProps?.onMount(editor, monaco);
    });

    expect(mocks.registerGraphQLLanguage).toHaveBeenCalledWith(monaco);
    expect(onModelChange).toHaveBeenLastCalledWith(editor, monaco, firstModel);

    model = secondModel;
    act(() => onDidChangeModel?.());

    expect(onModelChange).toHaveBeenLastCalledWith(editor, monaco, secondModel);
  });

  it('retains a writable named model for its request-tab owner', () => {
    render(
      <CodeEditor
        value="{}"
        path="inmemory://restura-tabs/tab-1/body.json"
        {...({ modelOwner: 'tab-1' } as object)}
      />
    );

    expect(mocks.editorProps).toMatchObject({
      path: 'inmemory://restura-tabs/tab-1/body.json',
      keepCurrentModel: true,
    });
  });

  it('does not retain a read-only result model', () => {
    render(
      <CodeEditor
        value={'{"hello":"world"}'}
        readOnly
        path="inmemory://restura-tabs/tab-1/response.json"
        {...({ modelOwner: 'tab-1' } as object)}
      />
    );

    expect(mocks.editorProps).toMatchObject({
      path: 'inmemory://restura-tabs/tab-1/response.json',
      keepCurrentModel: false,
    });
  });

  it('does not scan content without a variable-token prefix', () => {
    const model = { getValue: () => 'plain JSON without variables' };
    const editor = {
      getModel: () => model,
      updateOptions: vi.fn(),
      layout: vi.fn(),
      createDecorationsCollection: vi.fn(() => ({ clear: vi.fn(), set: vi.fn() })),
      onDidChangeModelContent: () => ({ dispose: vi.fn() }),
      onDidChangeModel: () => ({ dispose: vi.fn() }),
      getAction: () => undefined,
    };
    const monaco = { Range: class {} };

    render(
      <CodeEditor value="plain JSON without variables" getVariableStatus={() => 'resolved'} />
    );
    act(() => mocks.editorProps?.onMount(editor, monaco));

    expect(mocks.findVariableTokens).not.toHaveBeenCalled();
  });

  it('decorates known variables and plain-grammar unknowns, and leaves other text alone', async () => {
    const { scanVariableTokens } = await import('@shared/variables/tokens');
    mocks.findVariableTokens.mockImplementation(((text: string) =>
      scanVariableTokens(text)) as never);
    const text = '{{known key}} {{missing}} {{#if a}} {{/if}} {{ u | upper }} {{"k":1}}';
    const model = {
      uri: { toString: () => 'inmemory://m' },
      getValue: () => text,
      getPositionAt: (offset: number) => ({ lineNumber: 1, column: offset + 1 }),
    };
    const set = vi.fn();
    const editor = {
      getModel: () => model,
      updateOptions: vi.fn(),
      layout: vi.fn(),
      createDecorationsCollection: vi.fn((initial: unknown) => {
        set(initial);
        return { clear: vi.fn(), set };
      }),
      onDidChangeModelContent: () => ({ dispose: vi.fn() }),
      onDidChangeModel: () => ({ dispose: vi.fn() }),
      getAction: () => undefined,
    };
    const monaco = {
      Range: class {
        public startLine: number;
        public startColumn: number;

        constructor(startLine: number, startColumn: number) {
          this.startLine = startLine;
          this.startColumn = startColumn;
        }
      },
    };

    render(
      <CodeEditor
        value={text}
        getVariableStatus={(name) => (name === 'known key' ? 'resolved' : 'unresolved')}
      />
    );
    act(() => mocks.editorProps?.onMount(editor, monaco));

    const decorations = set.mock.calls.at(-1)?.[0] as Array<{
      options: { inlineClassName: string };
    }>;
    expect(decorations.map((d) => d.options.inlineClassName)).toEqual([
      'monaco-var-resolved',
      'monaco-var-unresolved',
    ]);
  });

  it('Cmd/Ctrl+Enter inside the editor fires the app-wide send shortcut', () => {
    const actions: Array<{ id: string; keybindings?: number[]; run: () => void }> = [];
    const editor = {
      getModel: () => ({ uri: { toString: () => 'inmemory://x' }, getValue: () => '{}' }),
      updateOptions: vi.fn(),
      layout: vi.fn(),
      onDidChangeModelContent: () => ({ dispose: vi.fn() }),
      onDidChangeModel: () => ({ dispose: vi.fn() }),
      getAction: () => undefined,
      addAction: (a: (typeof actions)[number]) => {
        actions.push(a);
        return { dispose: vi.fn() };
      },
      onDidDispose: vi.fn(),
    };
    const monaco = { Range: class {}, KeyMod: { CtrlCmd: 2048 }, KeyCode: { Enter: 3 } };
    render(<CodeEditor value="{}" />);
    act(() => mocks.editorProps?.onMount(editor, monaco));

    const send = actions.find((a) => a.keybindings?.includes(2048 | 3));
    expect(send).toBeDefined();
    const seen: KeyboardEvent[] = [];
    const listener = (e: KeyboardEvent) => seen.push(e);
    window.addEventListener('keydown', listener);
    send?.run();
    window.removeEventListener('keydown', listener);
    expect(seen).toHaveLength(1);
    expect(seen[0]?.key).toBe('Enter');
    expect(seen[0]?.metaKey || seen[0]?.ctrlKey).toBe(true);
    expect(seen[0]?.defaultPrevented).toBe(false);
  });

  it('leaves no action behind in Monaco once an editor is disposed', () => {
    const live = new Set<string>();
    for (let i = 0; i < 5; i++) {
      const onDispose: Array<() => void> = [];
      const editor = {
        getModel: () => ({ uri: { toString: () => 'inmemory://x' }, getValue: () => '{}' }),
        updateOptions: vi.fn(),
        layout: vi.fn(),
        onDidChangeModelContent: () => ({ dispose: vi.fn() }),
        onDidChangeModel: () => ({ dispose: vi.fn() }),
        getAction: () => undefined,
        addAction: ({ id }: { id: string }) => {
          live.add(`${id}#${i}`);
          return { dispose: () => live.delete(`${id}#${i}`) };
        },
        onDidDispose: (listener: () => void) => onDispose.push(listener),
      };
      const monaco = { Range: class {}, KeyMod: { CtrlCmd: 2048 }, KeyCode: { Enter: 3 } };
      const { unmount } = render(<CodeEditor value="{}" />);
      act(() => mocks.editorProps?.onMount(editor, monaco));
      expect(live.size).toBe(1);
      unmount();
      // @monaco-editor/react disposes the editor on unmount.
      for (const listener of onDispose) listener();
      expect(live.size).toBe(0);
    }
  });
});

/** A text model that applies edits, and an editor showing whichever model is set. */
function fakeEditor(initial: Record<string, string>, active: string) {
  const undo: string[] = [];
  const contentListeners: Array<() => void> = [];
  const models = Object.fromEntries(
    Object.keys(initial).map((path) => [
      path,
      {
        text: initial[path] as string,
        getValue() {
          return this.text;
        },
        getFullModelRange: () => 'full',
        pushStackElement: vi.fn(),
        pushEditOperations(_selections: unknown, edits: Array<{ text: string }>) {
          undo.push(this.text);
          this.text = edits[0]?.text ?? '';
          for (const listener of contentListeners) listener();
        },
        setValue: vi.fn(),
        dispose: vi.fn(),
      },
    ])
  );
  let current = active;
  let modelListener: (() => void) | undefined;
  const editor = {
    getModel: () => models[current],
    getValue: () => models[current]?.text,
    updateOptions: vi.fn(),
    layout: vi.fn(),
    saveViewState: vi.fn(() => 'view'),
    restoreViewState: vi.fn(),
    onDidChangeModelContent: (listener: () => void) => {
      contentListeners.push(listener);
      return { dispose: vi.fn() };
    },
    onDidChangeModel: (listener: () => void) => {
      modelListener = listener;
      return { dispose: vi.fn() };
    },
    getAction: () => undefined,
  };
  const show = (path: string) => {
    current = path;
    modelListener?.();
  };
  return { editor, models, undo, show, contentListeners };
}

describe('CodeEditor with a retained model', () => {
  const monaco = { Range: class {} };

  it('shows the current value when it remounts on a model that holds older text', () => {
    const { editor, models, undo } = fakeEditor({ a: '{"old":1}' }, 'a');
    const onChange = vi.fn();
    render(<CodeEditor value='{"new":2}' path="a" modelOwner="tab-1" onChange={onChange} />);
    act(() => mocks.editorProps?.onMount(editor, monaco));

    expect(models.a?.text).toBe('{"new":2}');
    // An edit, not a reset: the older text is one undo away.
    expect(undo).toEqual(['{"old":1}']);
    expect(models.a?.setValue).not.toHaveBeenCalled();
    expect(editor.restoreViewState).toHaveBeenCalledWith('view');
  });

  it('leaves a model that already holds the value alone', () => {
    const { editor, undo } = fakeEditor({ a: 'x\r\ny' }, 'a');
    render(<CodeEditor value={'x\ny'} path="a" modelOwner="tab-1" />);
    act(() => mocks.editorProps?.onMount(editor, monaco));
    expect(undo).toEqual([]);
  });

  it('brings the model of a new path up to date without reporting an edit', () => {
    const { editor, models, show, contentListeners } = fakeEditor({ a: 'A', b: 'old B' }, 'a');
    const onChange = vi.fn();
    const props = { modelOwner: 'tab-1', language: 'plaintext', onChange };
    const { rerender } = render(<CodeEditor value="A" path="a" {...props} />);
    act(() => mocks.editorProps?.onMount(editor, monaco));
    // As @monaco-editor/react does: report every content change to onChange.
    contentListeners.push(() => mocks.editorProps?.onChange(editor.getValue()));

    mocks.onPath = show;
    rerender(<CodeEditor value="B" path="b" {...props} />);

    expect(models.b?.text).toBe('B');
    expect(models.a?.text).toBe('A');
    // The model of the path we left stays retained for when we come back.
    expect(models.a?.dispose).not.toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('does not touch the model when the value changes while mounted (typing)', () => {
    const { editor, undo } = fakeEditor({ a: 'A' }, 'a');
    const { rerender } = render(<CodeEditor value="A" path="a" modelOwner="tab-1" />);
    act(() => mocks.editorProps?.onMount(editor, monaco));
    rerender(<CodeEditor value="AB" path="a" modelOwner="tab-1" />);
    expect(undo).toEqual([]);
  });
});
