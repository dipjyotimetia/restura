'use client';

import { listGraphQLOperations } from '@shared/graphql/operations';
import { AlertCircle, CheckCircle2, ChevronDown, ChevronRight } from 'lucide-react';
import type * as Monaco from 'monaco-editor';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CodeEditorSkeleton } from '@/components/shared/CodeEditorSkeleton';
import { registerGraphQLCompletionProvider } from '@/features/graphql/lib/completionProvider';
import { setupDebouncedDiagnostics } from '@/features/graphql/lib/diagnosticsProvider';
import { buildErrorMarkers, sentLocationToRange } from '@/features/graphql/lib/graphqlErrors';
import {
  type GraphQLOperationInfo,
  resolveGraphQLOperationState,
} from '@/features/graphql/lib/operationSelection';
import { generateVariablesTemplate, parseVariables } from '@/features/graphql/lib/queryParser';
import { useEffectiveGraphQLSchema } from '@/features/graphql/lib/useEffectiveGraphQLSchema';
import { validateQuery } from '@/features/graphql/lib/validation';
import { markVariablesEdited, nextAutoVariables } from '@/features/graphql/lib/variablesEdited';
import { readVariablesText } from '@/features/graphql/lib/variablesText';
import { useGraphQLErrorStore } from '@/features/graphql/store/useGraphQLErrorStore';
import { lazyComponent } from '@/lib/shared/lazyComponent';
import { addEditorAction } from '@/lib/shared/monacoModelLifecycle';
import { cn } from '@/lib/shared/utils';
import { useActiveTab } from '@/store/selectors';
import type { GraphQLImportedSchema } from '@/types';
import { GraphQLOperationPicker } from './GraphQLOperationPicker';

const CodeEditor = lazyComponent(
  () => import('@/components/shared/CodeEditor'),
  <CodeEditorSkeleton className="h-[260px]" />
);

let completionProviderRegistered = false;
type SchemaGetter = Parameters<typeof registerGraphQLCompletionProvider>[1];
// The completion provider is registered once for the whole app, so it reads the
// schema of whichever editor instance is mounted now (set on mount/model change,
// cleared on unmount) instead of freezing the first instance's ref.
let currentSchemaGetter: SchemaGetter | null = null;
// Editors that already carry the run-operation-at-cursor action.
const runActionEditors = new WeakSet<Monaco.editor.IStandaloneCodeEditor>();

/** Marker owner for errors returned by the server (vs. local validation). */
const RESPONSE_MARKER_OWNER = 'graphql-response-errors';

interface GraphQLBodyEditorProps {
  query: string;
  variables: string;
  url: string;
  /** The request's imported schema; wins over the introspection cache. */
  importedSchema?: GraphQLImportedSchema;
  onQueryChange: (query: string) => void;
  onVariablesChange: (variables: string) => void;
  /** Selected operation (multi-operation documents); scopes the variables template. */
  operationName?: string | null;
  /** When set, operation chips render above the editor for multi-operation documents. */
  onSelectOperation?: (operation: GraphQLOperationInfo) => void;
  /** When set, Cmd/Ctrl+Enter in the query editor runs the operation under the cursor. */
  onRunAtCursor?: (offset: number) => void;
}

export default function GraphQLBodyEditor({
  query,
  variables,
  url,
  importedSchema,
  onQueryChange,
  onVariablesChange,
  operationName,
  onSelectOperation,
  onRunAtCursor,
}: GraphQLBodyEditorProps) {
  const [showVariables, setShowVariables] = useState(true);
  const diagnosticsRef = useRef<Monaco.IDisposable | null>(null);
  const editorRef = useRef<{
    editor: Monaco.editor.IStandaloneCodeEditor;
    monaco: typeof Monaco;
    model: Monaco.editor.ITextModel;
  } | null>(null);
  const [editorGeneration, setEditorGeneration] = useState(0);
  const activeTabId = useActiveTab()?.id;
  const responseErrors = useGraphQLErrorStore((s) =>
    activeTabId ? s.byTab[activeTabId] : undefined
  );
  const focusRequest = useGraphQLErrorStore((s) => s.focus);
  const { result: schemaResult, executable: executableSchema } = useEffectiveGraphQLSchema(
    url,
    importedSchema
  );

  // Refs so Monaco providers always read the latest schema without re-registering
  const schemaRef = useRef(schemaResult);
  const executableSchemaRef = useRef(executableSchema);
  useEffect(() => {
    schemaRef.current = schemaResult;
  }, [schemaResult]);
  useEffect(() => {
    executableSchemaRef.current = executableSchema;
  }, [executableSchema]);

  const schemaGetter = useCallback<SchemaGetter>(() => schemaRef.current?.schema ?? null, []);

  const onRunAtCursorRef = useRef(onRunAtCursor);
  useEffect(() => {
    onRunAtCursorRef.current = onRunAtCursor;
  }, [onRunAtCursor]);

  const operationState = useMemo(
    () => resolveGraphQLOperationState(query, operationName),
    [query, operationName]
  );
  const extractedVariables = useMemo(
    () => parseVariables(query, operationName),
    [query, operationName]
  );

  // Keep untouched variables in step with the query, but only once it parses: a
  // half-typed definition (`$id: I`) would leave a template for the wrong type.
  useEffect(() => {
    if (!listGraphQLOperations(query).parsed) return;
    const next = nextAutoVariables(
      activeTabId,
      variables,
      generateVariablesTemplate(extractedVariables)
    );
    if (next !== null) onVariablesChange(next);
  }, [activeTabId, query, extractedVariables, variables, onVariablesChange]);

  const handleUserVariablesChange = useCallback(
    (value: string) => {
      markVariablesEdited(activeTabId);
      onVariablesChange(value);
    },
    [activeTabId, onVariablesChange]
  );

  // Validation is synchronous and purely derived from the query + schema, so
  // compute it during render rather than mirroring it into state via an effect
  // (which would force an extra render pass on every keystroke).
  const validationErrors = useMemo(
    () => (query.trim() ? validateQuery(query, executableSchema).errors.map((e) => e.message) : []),
    [query, executableSchema]
  );

  const handleQueryModelChange = useCallback(
    (
      editor: Monaco.editor.IStandaloneCodeEditor,
      monaco: typeof Monaco,
      model: Monaco.editor.ITextModel
    ) => {
      editorRef.current = { editor, monaco, model };
      setEditorGeneration((g) => g + 1);
      if (onRunAtCursorRef.current && !runActionEditors.has(editor)) {
        runActionEditors.add(editor);
        // Per-editor action (addCommand keybindings leak across editor instances).
        // Monaco swallows the keystroke, so the window-level send shortcut
        // doesn't also fire.
        addEditorAction(editor, {
          id: 'restura.graphql.runOperationAtCursor',
          label: 'Run GraphQL operation under cursor',
          keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter],
          run: (ed) => {
            const position = ed.getPosition();
            const current = ed.getModel();
            if (!position || !current) return;
            onRunAtCursorRef.current?.(current.getOffsetAt(position));
          },
        });
      }
      currentSchemaGetter = schemaGetter;
      if (!completionProviderRegistered) {
        registerGraphQLCompletionProvider(monaco, () => currentSchemaGetter?.() ?? null);
        completionProviderRegistered = true;
      }
      diagnosticsRef.current?.dispose();
      diagnosticsRef.current = setupDebouncedDiagnostics(
        monaco,
        model,
        () => executableSchemaRef.current
      );
    },
    [schemaGetter]
  );

  useEffect(() => {
    currentSchemaGetter = schemaGetter;
    return () => {
      if (currentSchemaGetter === schemaGetter) currentSchemaGetter = null;
    };
  }, [schemaGetter]);

  useEffect(
    () => () => {
      diagnosticsRef.current?.dispose();
    },
    []
  );

  // Server-reported error locations index into the query that was SENT
  // (after `{{var}}` substitution), so they're mapped back onto the editor
  // text, and only while the editor still holds the query as it was at send
  // time (markers vanish on edit and come back on undo).
  // `editorGeneration` re-runs this once Monaco hands over a model.
  const liveErrors = responseErrors && responseErrors.query === query ? responseErrors : undefined;
  useEffect(() => {
    const ctx = editorRef.current;
    if (!ctx || ctx.model.isDisposed()) return;
    const markers = liveErrors
      ? buildErrorMarkers(query, liveErrors.errors, liveErrors.sentQuery ?? query)
      : [];
    ctx.monaco.editor.setModelMarkers(ctx.model, RESPONSE_MARKER_OWNER, markers);
  }, [liveErrors, query, editorGeneration]);

  // "Jump to location" from an errors panel. `editorGeneration` lets a request
  // made before the editor mounted (e.g. from another sub-tab) land once it
  // exists. A request against a stale (edited) or unmappable query is
  // discarded rather than selecting unrelated text.
  useEffect(() => {
    const ctx = editorRef.current;
    if (!ctx || !focusRequest || focusRequest.tabId !== activeTabId) return;
    const consume = () => useGraphQLErrorStore.getState().consumeFocus(focusRequest.nonce);
    const range = liveErrors
      ? sentLocationToRange(query, liveErrors.sentQuery ?? query, focusRequest.location)
      : null;
    if (!range) {
      consume();
      return;
    }
    ctx.editor.revealRangeInCenter(range);
    ctx.editor.setSelection(range);
    ctx.editor.focus();
    consume();
  }, [focusRequest, activeTabId, editorGeneration, liveErrors, query]);

  const variablesValid = readVariablesText(variables) !== undefined;

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      {/* Validation errors banner */}
      {validationErrors.length > 0 && (
        <div
          className="mx-3 mt-2 mb-1 px-2 py-1.5 rounded-sp-btn border text-sp-11 font-mono"
          style={{
            background: 'color-mix(in srgb, var(--color-danger) 8%, transparent)',
            borderColor: 'color-mix(in srgb, var(--color-danger) 25%, transparent)',
            color: 'var(--color-danger)',
          }}
        >
          {validationErrors.slice(0, 3).map((error, i) => (
            <div key={i} className="flex items-start gap-1.5">
              <AlertCircle className="h-3 w-3 mt-0.5 shrink-0" />
              <span>{error}</span>
            </div>
          ))}
          {validationErrors.length > 3 && (
            <div className="text-sp-dim mt-1">
              …and {validationErrors.length - 3} more error
              {validationErrors.length - 3 === 1 ? '' : 's'}
            </div>
          )}
        </div>
      )}

      {onSelectOperation && (
        <GraphQLOperationPicker
          operations={operationState.operations}
          selected={operationState.selected}
          onSelect={onSelectOperation}
        />
      )}

      {/* Query editor — rendered inside a CodeEditorFrame-like dark surface */}
      {/* The query always keeps most of the height; Variables gives way first. */}
      <div className="min-h-0 shrink-0 grow basis-3/5 p-2">
        <div
          className="rounded-sp-card border border-sp-line overflow-hidden h-full"
          style={{ background: 'var(--sp-code)' }}
        >
          <CodeEditor
            frameless
            value={query}
            onChange={onQueryChange}
            language="graphql"
            height="100%"
            ariaLabel="GraphQL query"
            onModelChange={handleQueryModelChange}
            {...(activeTabId ? { path: `tab-${activeTabId}-graphql-query` } : {})}
            {...(activeTabId ? { modelOwner: activeTabId } : {})}
          />
        </div>
      </div>

      {/* Variables strip — chevron + sp-label + valid/invalid tag */}
      <div
        className={cn(
          'flex flex-col border-t border-sp-line',
          showVariables ? 'min-h-8 shrink basis-[180px]' : 'shrink-0'
        )}
      >
        <button
          type="button"
          onClick={() => setShowVariables((v) => !v)}
          className="flex items-center gap-2 w-full shrink-0 text-left px-3 h-8 hover:bg-sp-hover transition-colors"
          aria-expanded={showVariables}
        >
          {showVariables ? (
            <ChevronDown className="h-3 w-3 text-sp-dim" />
          ) : (
            <ChevronRight className="h-3 w-3 text-sp-dim" />
          )}
          <span className="sp-label">Variables</span>
          <span className="text-sp-dim text-sp-11 font-mono">·</span>
          <span
            className="inline-flex items-center gap-1 sp-label"
            style={{
              color: variablesValid ? 'var(--color-success)' : 'var(--color-danger)',
            }}
          >
            {variablesValid ? (
              <CheckCircle2 className="h-3 w-3" />
            ) : (
              <AlertCircle className="h-3 w-3" />
            )}
            {variablesValid ? 'valid' : 'invalid'}
          </span>
          {extractedVariables.length > 0 && (
            <span className="ml-auto text-sp-dim text-sp-10 font-mono">
              {extractedVariables.length} detected
            </span>
          )}
        </button>

        {showVariables && (
          <div className="min-h-0 flex-1 px-2 pb-2">
            <div
              className="h-full rounded-sp-card border border-sp-line overflow-hidden"
              style={{ background: 'var(--sp-code)' }}
            >
              <CodeEditor
                frameless
                value={variables}
                onChange={handleUserVariablesChange}
                language="json"
                height="100%"
                ariaLabel="GraphQL variables"
                formatOnMount={false}
                {...(activeTabId ? { path: `tab-${activeTabId}-graphql-variables` } : {})}
                {...(activeTabId ? { modelOwner: activeTabId } : {})}
              />
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
