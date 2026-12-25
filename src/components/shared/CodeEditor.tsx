'use client';

import type { BeforeMount, OnMount } from '@monaco-editor/react';
import Editor from '@monaco-editor/react';
import { Check, Copy } from 'lucide-react';
import type * as Monaco from 'monaco-editor';
import { useTheme } from 'next-themes';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { registerGraphQLLanguage } from '@/features/graphql/lib/monacoGraphql';
import { jsonDefaults } from '@/lib/shared/monaco-setup';
import {
  addEditorAction,
  retainMonacoModel,
  syncEditorModelValue,
} from '@/lib/shared/monacoModelLifecycle';
import { cn } from '@/lib/shared/utils';
import { findVariableTokens, tokenDisplayStatus } from '@/lib/shared/variableTokens';

interface CodeEditorProps {
  value: string;
  onChange?: (value: string) => void;
  language?: string;
  readOnly?: boolean;
  height?: string | number;
  minimap?: boolean;
  showCopyButton?: boolean;
  /** No border, radius or tint: the parent already draws the well around the editor. */
  frameless?: boolean;
  onEditorMount?: (
    editor: Monaco.editor.IStandaloneCodeEditor,
    monaco: typeof Monaco,
    defaults: typeof jsonDefaults
  ) => void;
  /** Runs for the initial Monaco model and each later path/model switch. */
  onModelChange?: (
    editor: Monaco.editor.IStandaloneCodeEditor,
    monaco: typeof Monaco,
    model: Monaco.editor.ITextModel
  ) => void;
  /** Accessible name for Monaco's input textarea. */
  ariaLabel?: string;
  /** Format JSON when first mounted. Disable for draft editors to retain undo history exactly. */
  formatOnMount?: boolean;
  /**
   * Optional Monaco model path. When provided, @monaco-editor/react keeps a
   * dedicated ITextModel per path so cursor, selection, fold state and the
   * undo stack survive remounts/tab switches. Use a stable, unique key per
   * editor role (e.g. `tab-<id>-body`).
   */
  path?: string;
  /** Request-tab id that owns a retained Monaco model. */
  modelOwner?: string;
  /**
   * When provided, `{{var}}` tokens in the content are decorated inline:
   * resolved → accent token style, unresolved → warning style with a hover.
   * Receives the inner variable name (braces stripped, trimmed). Omit to leave
   * the content undecorated.
   */
  getVariableStatus?: (name: string) => 'resolved' | 'unresolved';
}

export default function CodeEditor({
  value,
  onChange,
  language = 'json',
  readOnly = false,
  height = '400px',
  minimap = false,
  showCopyButton = true,
  frameless = false,
  onEditorMount,
  onModelChange,
  ariaLabel: ariaLabelProp,
  formatOnMount = true,
  path,
  modelOwner,
  getVariableStatus,
}: CodeEditorProps) {
  const ariaLabel = ariaLabelProp ?? (readOnly ? 'Code viewer' : 'Code editor');
  const { resolvedTheme } = useTheme();
  const editorRef = useRef<Monaco.editor.IStandaloneCodeEditor | null>(null);
  const monacoRef = useRef<typeof Monaco | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const decorationsRef = useRef<Monaco.editor.IEditorDecorationsCollection | null>(null);
  const contentListenerRef = useRef<Monaco.IDisposable | null>(null);
  const modelListenerRef = useRef<Monaco.IDisposable | null>(null);
  // Keep the latest classifier reachable from the (once-bound) content-change
  // listener without re-subscribing on every render.
  const getVariableStatusRef = useRef(getVariableStatus);
  const onModelChangeRef = useRef(onModelChange);
  const modelOwnerRef = useRef(modelOwner);
  const modelPathRef = useRef(path);
  const valueRef = useRef(value);
  const readOnlyRef = useRef(readOnly);
  // True while the value prop is copied into a model: that is not a user edit.
  const syncingRef = useRef(false);
  const [copied, setCopied] = useState(false);

  // Recompute the {{var}} decorations from the current model contents. Resolved
  // tokens get the accent style; unresolved ones get a warning style + hover.
  const applyVariableDecorations = useCallback(() => {
    const editor = editorRef.current;
    const monaco = monacoRef.current;
    if (!editor || !monaco) return;
    const model = editor.getModel();
    if (!model) return;
    const classify = getVariableStatusRef.current;
    if (!classify) {
      decorationsRef.current?.clear();
      return;
    }
    const text = model.getValue();
    // Most request bodies do not interpolate variables. Avoid a full regex scan
    // (and decoration allocation) on every keystroke in those large documents.
    if (!text.includes('{{')) {
      decorationsRef.current?.clear();
      return;
    }
    const decorations: Monaco.editor.IModelDeltaDecoration[] = findVariableTokens(text).flatMap(
      (token) => {
        const status = tokenDisplayStatus(token.name, classify);
        if (status === 'plain') return [];
        const startPos = model.getPositionAt(token.start);
        const endPos = model.getPositionAt(token.end);
        const unresolved = status === 'unresolved';
        return [
          {
            range: new monaco.Range(
              startPos.lineNumber,
              startPos.column,
              endPos.lineNumber,
              endPos.column
            ),
            options: {
              inlineClassName: unresolved ? 'monaco-var-unresolved' : 'monaco-var-resolved',
              ...(unresolved
                ? { hoverMessage: { value: `Unresolved variable: \`${token.name}\`` } }
                : {}),
            },
          },
        ];
      }
    );
    if (decorationsRef.current) {
      decorationsRef.current.set(decorations);
    } else {
      decorationsRef.current = editor.createDecorationsCollection(decorations);
    }
  }, []);

  const handleBeforeEditorMount: BeforeMount = (monaco) => {
    if (language === 'graphql') {
      registerGraphQLLanguage(monaco);
    }
  };

  // Layout effect: @monaco-editor/react swaps the model in a passive effect, and
  // the model-change listener below must already see the props of that render.
  useLayoutEffect(() => {
    valueRef.current = value;
    readOnlyRef.current = readOnly;
    modelOwnerRef.current = modelOwner;
    modelPathRef.current = path;
  }, [value, readOnly, modelOwner, path]);

  const syncValue = (editor: Monaco.editor.IStandaloneCodeEditor) => {
    syncingRef.current = true;
    try {
      syncEditorModelValue(editor, valueRef.current, readOnlyRef.current);
    } finally {
      syncingRef.current = false;
    }
  };

  const notifyModelChange = useCallback(
    (editor: Monaco.editor.IStandaloneCodeEditor, monaco: typeof Monaco) => {
      const model = editor.getModel();
      if (!model) return;
      const owner = modelOwnerRef.current;
      const modelPath = modelPathRef.current;
      if (owner && modelPath) retainMonacoModel(owner, modelPath, model);
      applyVariableDecorations();
      onModelChangeRef.current?.(editor, monaco, model);
    },
    [applyVariableDecorations]
  );

  const handleEditorDidMount: OnMount = (editor, monaco) => {
    editorRef.current = editor;
    monacoRef.current = monaco;

    editor.updateOptions({
      fontSize: 13,
      lineNumbers: 'on',
      minimap: { enabled: minimap },
      scrollBeyondLastLine: false,
      wordWrap: 'on',
      wrappingIndent: 'indent',
      automaticLayout: false,
      tabSize: 2,
      readOnly,
    });

    syncValue(editor);

    // Auto-format on mount if JSON
    if (formatOnMount && language === 'json' && value) {
      try {
        editor.getAction('editor.action.formatDocument')?.run();
      } catch {
        // Ignore formatting errors
      }
    }

    editor.layout();

    // Variable highlighting: paint once, then on every model edit (covers both
    // typing and external value-prop updates, which Monaco applies as edits).
    // Cmd/Ctrl+Enter is the app-wide send/run shortcut, but Monaco claims the
    // keystroke (insert line below) and stops it reaching the window listeners.
    // Re-dispatch it on window, as the command palette's "Send request" does.
    // Per-editor action (addCommand keybindings leak across editor instances);
    // registered before onEditorMount / onModelChange so a feature's own
    // binding (GraphQL "run operation at cursor") overrides it.
    if (typeof editor.addAction === 'function' && monaco.KeyMod && monaco.KeyCode) {
      addEditorAction(editor, {
        id: 'restura.sendShortcut',
        label: 'Send request',
        keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter],
        run: () => {
          window.dispatchEvent(
            new KeyboardEvent('keydown', {
              key: 'Enter',
              metaKey: true,
              bubbles: true,
              cancelable: true,
            })
          );
        },
      });
    }

    contentListenerRef.current = editor.onDidChangeModelContent(() => applyVariableDecorations());
    modelListenerRef.current = editor.onDidChangeModel(() => {
      syncValue(editor);
      notifyModelChange(editor, monaco);
    });
    onEditorMount?.(editor, monaco, jsonDefaults);
    notifyModelChange(editor, monaco);
  };

  // Dispose the content-change listener and decorations on unmount. (Monaco
  // also tears these down with the editor, but releasing explicitly keeps the
  // lifecycle self-contained.)
  useEffect(() => {
    return () => {
      contentListenerRef.current?.dispose();
      modelListenerRef.current?.dispose();
      decorationsRef.current?.clear();
    };
  }, []);

  // Re-decorate when the classifier identity changes (e.g. the active
  // environment switched, so resolved/unresolved verdicts change).
  useEffect(() => {
    getVariableStatusRef.current = getVariableStatus;
    applyVariableDecorations();
  }, [getVariableStatus, applyVariableDecorations]);

  useEffect(() => {
    onModelChangeRef.current = onModelChange;
  }, [onModelChange]);

  useEffect(() => {
    const model = editorRef.current?.getModel();
    if (model && modelOwner && path) retainMonacoModel(modelOwner, path, model);
  }, [modelOwner, path]);

  // @monaco-editor/react updates a model's language when the prop changes.
  // Register GraphQL first, then explicitly reapply the language so a model
  // that starts as JSON/plaintext can safely become GraphQL at runtime.
  useEffect(() => {
    const editor = editorRef.current;
    const monaco = monacoRef.current;
    const model = editor?.getModel();
    if (!editor || !monaco || !model) return;
    if (language === 'graphql') registerGraphQLLanguage(monaco);
    monaco.editor.setModelLanguage(model, language);
  }, [language]);

  // Handle resizing
  useEffect(() => {
    if (!containerRef.current) return;

    const resizeObserver = new ResizeObserver(() => {
      if (editorRef.current) {
        editorRef.current.layout();
      }
    });

    resizeObserver.observe(containerRef.current);

    return () => {
      resizeObserver.disconnect();
    };
  }, []);

  const handleChange = (value: string | undefined) => {
    if (onChange && value !== undefined && !syncingRef.current) {
      onChange(value);
    }
  };

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      toast.success('Copied to clipboard');
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error('Failed to copy to clipboard');
    }
  };

  return (
    <div
      ref={containerRef}
      className={cn(
        'relative overflow-hidden group h-full',
        !frameless && 'rounded-sp-card border border-sp-line bg-sp-code'
      )}
    >
      {showCopyButton && value && (
        <Button
          variant="ghost"
          size="icon"
          className="absolute top-2 right-2 z-10 h-8 w-8 opacity-0 pointer-coarse:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity bg-sp-solid border border-sp-line hover:bg-sp-solid"
          onClick={handleCopy}
          title="Copy to clipboard"
          aria-label={copied ? 'Copied to clipboard' : 'Copy to clipboard'}
        >
          {copied ? (
            <Check className="h-4 w-4 text-success" aria-hidden="true" />
          ) : (
            <Copy className="h-4 w-4" aria-hidden="true" />
          )}
        </Button>
      )}
      <Editor
        height={height}
        language={language}
        value={value}
        loading={
          <div className="flex h-full w-full items-center justify-center">
            <span className="text-sp-12 font-mono text-sp-dim animate-pulse">Loading editor…</span>
          </div>
        }
        theme={resolvedTheme === 'dark' ? 'restura-dark' : 'restura-light'}
        beforeMount={handleBeforeEditorMount}
        onChange={handleChange}
        onMount={handleEditorDidMount}
        {...(path !== undefined && { path })}
        // Response/diff viewers replace their value on every result. Keeping
        // their read-only model would retain the previous response text even
        // after the application state has advanced, so only editable request
        // models opt into cross-mount retention.
        keepCurrentModel={path !== undefined && modelOwner !== undefined && !readOnly}
        options={{
          readOnly,
          minimap: { enabled: minimap },
          scrollBeyondLastLine: false,
          fontSize: 13,
          fontFamily: '"JetBrains Mono", "SF Mono", Menlo, ui-monospace, monospace',
          lineNumbers: 'on',
          wordWrap: 'on',
          automaticLayout: false,
          ariaLabel,
        }}
      />
    </div>
  );
}
