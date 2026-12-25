import { render, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

const captured = vi.hoisted(() => ({ getters: [] as Array<() => unknown> }));

vi.mock('@/features/graphql/lib/completionProvider', () => ({
  registerGraphQLCompletionProvider: (_monaco: unknown, getSchema: () => unknown) => {
    captured.getters.push(getSchema);
    return { dispose: () => {} };
  },
}));
vi.mock('@/features/graphql/lib/diagnosticsProvider', () => ({
  setupDebouncedDiagnostics: () => ({ dispose: () => {} }),
}));

// Query editor stand-in: hands the builder a fake Monaco model once mounted.
vi.mock('@/components/shared/CodeEditor', async () => {
  const { useEffect } = await import('react');
  return {
    default: ({
      language,
      onModelChange,
    }: {
      language: string;
      onModelChange?: (editor: unknown, monaco: unknown, model: unknown) => void;
    }) => {
      useEffect(() => {
        if (language !== 'graphql') return;
        onModelChange?.(
          { addAction: () => ({ dispose: () => {} }), onDidDispose: () => {} },
          {
            KeyMod: { CtrlCmd: 1 },
            KeyCode: { Enter: 2 },
            editor: { setModelMarkers: () => {} },
          },
          { isDisposed: () => false }
        );
      }, [language, onModelChange]);
      return null;
    },
  };
});

import GraphQLBodyEditor from '../GraphQLBodyEditor';

const sdl = (type: string) => ({
  sdl: `type Query {\n  viewer: ${type}\n}\n\ntype ${type} {\n  id: ID!\n}`,
  source: 'sdl' as const,
  importedAt: 1,
});

function mount(type: string) {
  return render(
    <GraphQLBodyEditor
      query="{ viewer { id } }"
      variables="{}"
      url={`https://${type}.example/graphql`}
      importedSchema={sdl(type)}
      onQueryChange={() => {}}
      onVariablesChange={() => {}}
    />
  );
}

describe('GraphQLBodyEditor completion schema (G-3)', () => {
  it('serves the schema of the instance mounted now, not the first one', async () => {
    const first = mount('Alpha');
    await waitFor(() => expect(captured.getters).toHaveLength(1));
    const getSchema = captured.getters[0] as () => unknown;
    expect(JSON.stringify(getSchema())).toContain('Alpha');
    first.unmount();
    expect(getSchema()).toBeNull();

    mount('Beta');
    // Still the single app-wide provider, now reading the new instance.
    await waitFor(() => expect(JSON.stringify(getSchema())).toContain('Beta'));
    expect(captured.getters).toHaveLength(1);
    expect(JSON.stringify(getSchema())).not.toContain('Alpha');
  });
});
