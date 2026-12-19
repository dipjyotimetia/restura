import { isDestructiveTool, mcpToolDisplayName } from '@shared/protocol/mcp-tool-descriptor';
import { MousePointerClick, Play, Sparkles, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ConfirmDialog } from '@/components/shared/ConfirmDialog';
import { ResponseEmptyState } from '@/components/shared/ResponseEmptyState';
import { Button } from '@/components/ui/button';
import { ScrollArea } from '@/components/ui/scroll-area';
import { CodeEditorFrame } from '@/components/ui/spatial';
import { Switch } from '@/components/ui/switch';
import {
  McpArgumentField,
  type McpArgumentField as McpArgumentFieldType,
  mcpNumberRangeError,
} from '@/features/mcp/components/McpArgumentField';
import { McpCompletableTextField } from '@/features/mcp/components/McpCompletableTextField';
import { McpToolHintBadges } from '@/features/mcp/components/McpToolHintBadges';
import { parseMcpArgument } from '@/features/mcp/lib/mcpArgumentValidation';
import {
  isArgumentRecord,
  type McpResolvedCallMeta,
  type McpTextResolver,
  type McpToolCall,
  mcpCallMeta,
  parseRawArguments,
  passThroughMcpResolver,
  resolveMcpFieldArguments,
  resolveMcpPromptArguments,
  resolveMcpRawArguments,
} from '@/features/mcp/lib/mcpArgumentVariables';
import { generateMcpTemplate } from '@/features/mcp/lib/mcpClient';
import type { McpJsonSchema, McpPromptDescriptor, McpToolDescriptor } from '@/types';

export type McpInvokeTab = 'tools' | 'resources' | 'templates' | 'prompts' | 'log' | 'events';

interface McpInvokeFormProps {
  tab: McpInvokeTab;
  tool: McpToolDescriptor | null;
  prompt: McpPromptDescriptor | null;
  /** `signal` aborts the call (Cancel). `meta`: masked copy + literal `{{var}}`s (#890). */
  onCall: (
    tool: McpToolDescriptor,
    args: Record<string, unknown>,
    signal: AbortSignal,
    meta?: McpResolvedCallMeta<Record<string, unknown>>
  ) => Promise<void>;
  onGet: (
    prompt: McpPromptDescriptor,
    args: Record<string, string>,
    signal: AbortSignal,
    meta?: McpResolvedCallMeta<Record<string, string>>
  ) => Promise<void>;
  /** `{{var}}` resolver for one call's scope snapshot; omitted, args go as typed. */
  getResolver?: () => McpTextResolver;
  /**
   * Saved argument values for `tool` (from the tab's request). Seeds the form
   * when the tool loads; when undefined the schema template is used instead.
   */
  toolArguments?: Record<string, unknown> | undefined;
  /** Reports the current (best-effort parsed) tool arguments on every edit. */
  onToolArgumentsChange?: (args: Record<string, unknown>) => void;
  /** Saved argument values for `prompt`. */
  promptArguments?: Record<string, string> | undefined;
  /** Reports the current prompt arguments on every edit. */
  onPromptArgumentsChange?: (args: Record<string, string>) => void;
  /** `completion/complete` for a prompt argument; omitted when the server lacks the capability. */
  onCompletePrompt?: (
    promptName: string,
    argument: { name: string; value: string },
    context: Record<string, string>
  ) => Promise<string[]>;
}

/** The invocation surface deliberately delegates transport work to the builder-owned client. */
export function McpInvokeForm({
  tab,
  tool,
  prompt,
  onCall,
  onGet,
  toolArguments,
  onToolArgumentsChange,
  promptArguments,
  onPromptArgumentsChange,
  onCompletePrompt,
  getResolver,
}: McpInvokeFormProps) {
  if (tab === 'tools')
    return (
      <InvokeToolForm
        tool={tool}
        onCall={onCall}
        getResolver={getResolver}
        initialArguments={toolArguments}
        onArgumentsChange={onToolArgumentsChange}
      />
    );
  if (tab === 'prompts')
    return (
      <InvokePromptForm
        prompt={prompt}
        onGet={onGet}
        getResolver={getResolver}
        initialArguments={promptArguments}
        onArgumentsChange={onPromptArgumentsChange}
        onComplete={onCompletePrompt}
      />
    );
  return <EmptyMcpInvokeForm tab={tab} />;
}

/**
 * Persistable view of the raw field strings: parsed where the value is valid
 * for its schema type, the raw string otherwise (so half-typed JSON survives a
 * save/reopen round-trip verbatim).
 */
function toPersistedArguments(
  fields: McpArgumentFieldType[],
  values: Record<string, string>
): Record<string, unknown> {
  const args: Record<string, unknown> = {};
  for (const field of fields) {
    const raw = values[field.name];
    if (raw === undefined || raw === '') continue;
    const parsed = parseFieldArgument(field, raw);
    args[field.name] = parsed.ok ? parsed.value : raw;
  }
  return args;
}

/**
 * Apply only the user-edited fields onto the saved arguments. Keys the current
 * tool schema doesn't declare (`additionalProperties`, CLI/OpenCollection
 * authored, or from an older schema) and untouched values — including saved
 * empty strings — survive verbatim. Clearing an edited field removes it.
 */
function mergeEditedArguments(
  saved: Record<string, unknown>,
  fields: McpArgumentFieldType[],
  values: Record<string, string>,
  edited: ReadonlySet<string>
): Record<string, unknown> {
  const args: Record<string, unknown> = { ...saved };
  for (const field of fields) {
    if (!edited.has(field.name)) continue;
    const raw = values[field.name];
    if (raw === undefined || raw === '') {
      delete args[field.name];
      continue;
    }
    const parsed = parseFieldArgument(field, raw);
    args[field.name] = parsed.ok ? parsed.value : raw;
  }
  return args;
}

export function flattenMcpArgumentFields(
  schema: McpJsonSchema | undefined
): McpArgumentFieldType[] {
  if (!schema?.properties) return [];
  const required = new Set(schema.required ?? []);
  return Object.entries(schema.properties).map(([name, sub]) => {
    const type = describeMcpSchemaType(sub);
    const field: McpArgumentFieldType = {
      name,
      type,
      required: required.has(name),
      isComplex: type === 'object' || type === 'array' || type === 'json',
    };
    if (sub.description !== undefined) field.description = sub.description;
    const enumValues = sub.enum?.filter(
      (v): v is string | number | boolean =>
        typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean'
    );
    if (enumValues && enumValues.length > 0 && !field.isComplex) {
      field.enumValues = enumValues.map(String);
      field.enumValueTypes = enumValues;
    }
    // `minimum`/`maximum` are standard JSON Schema but not on McpJsonSchema.
    const bounds = sub as { minimum?: unknown; maximum?: unknown };
    if (typeof bounds.minimum === 'number') field.minimum = bounds.minimum;
    if (typeof bounds.maximum === 'number') field.maximum = bounds.maximum;
    if (sub.default !== undefined) field.defaultValue = sub.default;
    return field;
  });
}

/**
 * The schema declares no argument fields but isn't explicitly empty
 * (`properties: {}`), e.g. `additionalProperties`, `oneOf`, or no schema — so
 * the form can't render fields and offers raw JSON instead of claiming the
 * tool takes no arguments.
 */
function needsRawArguments(schema: McpJsonSchema | undefined): boolean {
  return !schema?.properties;
}

/**
 * Effective single type of a property: `"null"` is dropped from union types,
 * a missing `type` is inferred from enum/properties/items, and anything that
 * can't be reduced to one scalar/object/array type (anyOf/oneOf, multi-type
 * unions) is `json` — entered as raw JSON so values keep their type.
 */
function describeMcpSchemaType(schema: McpJsonSchema | undefined): string {
  if (!schema) return 'any';
  if (schema.anyOf?.length || schema.oneOf?.length) return 'json';
  if (schema.type) {
    const types = (Array.isArray(schema.type) ? schema.type : [schema.type]).filter(
      (t) => t !== 'null'
    );
    if (types.length === 1) return types[0] as string;
    return types.length === 0 ? 'any' : 'json';
  }
  const first = schema.enum?.[0];
  if (typeof first === 'number') return 'number';
  if (typeof first === 'boolean') return 'boolean';
  if (typeof first === 'string') return 'string';
  if (schema.properties) return 'object';
  if (schema.items) return 'array';
  return 'any';
}

/** Parse a form value; enum selections map back to the schema's original typed value. */
function parseFieldArgument(field: McpArgumentFieldType, raw: string) {
  if (field.enumValues && field.enumValueTypes) {
    const index = field.enumValues.indexOf(raw);
    const original = index >= 0 ? field.enumValueTypes[index] : undefined;
    if (original !== undefined) return { ok: true as const, value: original };
  }
  return parseMcpArgument(raw, field.type);
}

function valueToString(value: unknown): string {
  if (value === undefined || value === null) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return JSON.stringify(value, null, 2);
}

function InvokeToolForm({
  tool,
  onCall,
  getResolver,
  initialArguments,
  onArgumentsChange,
}: {
  tool: McpToolDescriptor | null;
  onCall: McpInvokeFormProps['onCall'];
  getResolver?: McpInvokeFormProps['getResolver'] | undefined;
  initialArguments?: Record<string, unknown> | undefined;
  onArgumentsChange?: ((args: Record<string, unknown>) => void) | undefined;
}) {
  const fields = useMemo(() => flattenMcpArgumentFields(tool?.inputSchema), [tool]);
  const forceRaw = needsRawArguments(tool?.inputSchema);
  const [values, setValues] = useState<Record<string, string>>({});
  // Raw JSON mode: edit the whole arguments object as JSON (complex/unknown schemas).
  const [rawMode, setRawMode] = useState(false);
  const [rawText, setRawText] = useState('{}');
  const [rawError, setRawError] = useState<string | null>(null);
  const useRaw = rawMode || forceRaw;
  const [validationErrors, setValidationErrors] = useState<Record<string, string>>({});
  const [running, setRunning] = useState(false);
  const [pendingArgs, setPendingArgs] = useState<McpToolCall | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  // Read through a ref so persisting an edit (which feeds back in as
  // `initialArguments`) never re-runs the seeding effect below.
  const initialArgumentsRef = useRef(initialArguments);
  initialArgumentsRef.current = initialArguments;
  // Saved arguments the form was seeded from, and the fields the user has
  // touched since. Edits are merged onto the saved object so restoring a
  // request never rewrites it: unknown keys and untouched values are kept.
  const savedArgumentsRef = useRef<Record<string, unknown> | undefined>(undefined);
  const editedFieldsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    savedArgumentsRef.current = undefined;
    editedFieldsRef.current = new Set();
    setRawMode(false);
    setRawError(null);
    if (!tool) {
      setValues({});
      return;
    }
    const saved = initialArgumentsRef.current;
    if (isArgumentRecord(saved)) savedArgumentsRef.current = saved;
    const source: unknown = saved ?? generateMcpTemplate(tool.inputSchema);
    const next: Record<string, string> = {};
    if (isArgumentRecord(source)) {
      for (const field of fields) {
        // An unsaved form also prefills optional fields' schema defaults.
        const value = source[field.name] ?? (saved ? undefined : field.defaultValue);
        next[field.name] = valueToString(value);
      }
    }
    setValues(next);
    setRawText(JSON.stringify(isArgumentRecord(saved) ? saved : {}, null, 2));
    setValidationErrors({});
    // Seeding is not an edit: never report it, or reopening a saved request
    // would rewrite (and dirty) it. The template only persists once edited.
  }, [tool, fields]);

  const persistEdit = (fieldName: string, next: Record<string, string>) => {
    if (!onArgumentsChange) return;
    editedFieldsRef.current.add(fieldName);
    const saved = savedArgumentsRef.current;
    onArgumentsChange(
      saved
        ? mergeEditedArguments(saved, fields, next, editedFieldsRef.current)
        : toPersistedArguments(fields, next)
    );
  };

  const toggleRawMode = (on: boolean) => {
    if (on) {
      // Carry the field values over as the starting JSON.
      setRawText(JSON.stringify(toPersistedArguments(fields, values), null, 2));
    } else {
      const parsed = parseRawArguments(rawText);
      if (parsed.ok) {
        const next: Record<string, string> = {};
        for (const field of fields) next[field.name] = valueToString(parsed.value[field.name]);
        setValues(next);
      }
    }
    setRawError(null);
    setRawMode(on);
  };

  const handleCall = async () => {
    if (!tool) return;
    // One scope snapshot per call, so every argument resolves against the same values.
    const resolve = getResolver?.() ?? passThroughMcpResolver;
    if (useRaw) {
      const resolved = resolveMcpRawArguments(rawText, resolve);
      setRawError(resolved.ok ? null : resolved.error);
      if (resolved.ok) await submitCall(tool, resolved.call);
      return;
    }
    const resolved = resolveMcpFieldArguments(
      fields,
      values,
      resolve,
      parseFieldArgument,
      mcpNumberRangeError
    );
    if (!resolved.ok) {
      console.warn('MCP tool argument validation failed', {
        fields: Object.keys(resolved.errors),
        toolName: tool.name,
      });
      setValidationErrors(resolved.errors);
      return;
    }
    setValidationErrors({});
    await submitCall(tool, resolved.call);
  };

  const submitCall = async (target: McpToolDescriptor, call: McpToolCall) => {
    // Hints are untrusted, but an explicit destructiveHint is still worth a
    // speed bump before the call leaves the client.
    if (isDestructiveTool(target)) {
      setPendingArgs(call);
      return;
    }
    await runCall(target, call);
  };

  const runCall = async (target: McpToolDescriptor, call: McpToolCall) => {
    const controller = new AbortController();
    abortRef.current = controller;
    setRunning(true);
    try {
      // Meta only exists when a resolver ran; without one the args are as typed.
      const meta = getResolver ? [mcpCallMeta(call)] : [];
      await onCall(target, call.args, controller.signal, ...meta);
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      setRunning(false);
    }
  };

  if (!tool) return <EmptyMcpInvokeForm tab="tools" />;

  return (
    <div className="flex flex-col h-full min-h-0">
      <div className="flex items-center justify-between gap-2 px-3 h-10 border-b border-sp-line shrink-0">
        <InvokeTitle name={mcpToolDisplayName(tool)} />
        <InvokeActions
          running={running}
          onInvoke={handleCall}
          onCancel={() => abortRef.current?.abort()}
        />
      </div>
      <ScrollArea className="flex-1 min-h-0">
        <div className="p-3 space-y-3">
          <McpToolHintBadges tool={tool} />
          {tool.description && <p className="text-sp-12 text-sp-muted">{tool.description}</p>}
          {!forceRaw && fields.length > 0 && (
            <div className="flex items-center gap-2 text-sp-11-5 text-sp-muted">
              <Switch aria-label="Raw JSON" checked={rawMode} onCheckedChange={toggleRawMode} />
              <span aria-hidden="true">Raw JSON</span>
            </div>
          )}
          {useRaw ? (
            <div className="space-y-1.5">
              {forceRaw && (
                <p className="text-sp-11-5 text-sp-muted">
                  This tool&rsquo;s schema doesn&rsquo;t list argument fields. Enter the arguments
                  as a JSON object (leave <code>{'{}'}</code> for none).
                </p>
              )}
              <CodeEditorFrame gutter={false} className="min-h-[120px]">
                <textarea
                  aria-label="Arguments (JSON)"
                  aria-invalid={rawError !== null}
                  value={rawText}
                  spellCheck={false}
                  onChange={(event) => {
                    setRawText(event.target.value);
                    setRawError(null);
                    const parsed = parseRawArguments(event.target.value);
                    if (parsed.ok) onArgumentsChange?.(parsed.value);
                  }}
                  className="w-full h-full min-h-[100px] bg-transparent outline-none resize-y font-mono text-sp-12 text-sp-text"
                />
              </CodeEditorFrame>
              {rawError && (
                <p className="text-sp-11-5 text-danger" role="alert">
                  {rawError}
                </p>
              )}
            </div>
          ) : fields.length === 0 ? (
            <div className="text-sp-12 text-sp-dim italic">This tool takes no arguments.</div>
          ) : (
            fields.map((field) => (
              <McpArgumentField
                key={field.name}
                field={field}
                value={values[field.name] ?? ''}
                error={validationErrors[field.name]}
                onChange={(value) => {
                  const next = { ...values, [field.name]: value };
                  setValues(next);
                  persistEdit(field.name, next);
                  setValidationErrors((current) => {
                    if (current[field.name] === undefined) return current;
                    const { [field.name]: _removed, ...remaining } = current;
                    return remaining;
                  });
                }}
              />
            ))
          )}
        </div>
      </ScrollArea>
      <ConfirmDialog
        open={pendingArgs !== null}
        onOpenChange={(open) => {
          if (!open) setPendingArgs(null);
        }}
        title={`Invoke destructive tool "${mcpToolDisplayName(tool)}"?`}
        description="This server marks the tool as destructive (it may modify or delete data). Hints come from the server and are not verified. Continue only if you trust this server."
        confirmText="Invoke"
        variant="destructive"
        onConfirm={() => {
          const call = pendingArgs;
          setPendingArgs(null);
          if (call) void runCall(tool, call);
        }}
      />
    </div>
  );
}

function InvokePromptForm({
  prompt,
  onGet,
  getResolver,
  initialArguments,
  onArgumentsChange,
  onComplete,
}: {
  prompt: McpPromptDescriptor | null;
  onGet: McpInvokeFormProps['onGet'];
  getResolver?: McpInvokeFormProps['getResolver'] | undefined;
  initialArguments?: Record<string, string> | undefined;
  onArgumentsChange?: ((args: Record<string, string>) => void) | undefined;
  onComplete?: McpInvokeFormProps['onCompletePrompt'] | undefined;
}) {
  const [args, setArgs] = useState<Record<string, string>>({});
  const [running, setRunning] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const initialArgumentsRef = useRef(initialArguments);
  initialArgumentsRef.current = initialArguments;

  const promptName = prompt?.name;
  useEffect(() => {
    setArgs(promptName !== undefined ? (initialArgumentsRef.current ?? {}) : {});
  }, [promptName]);

  if (!prompt) return <EmptyMcpInvokeForm tab="prompts" />;
  const fields = prompt.arguments ?? [];

  const handleGet = async () => {
    const controller = new AbortController();
    abortRef.current = controller;
    setRunning(true);
    try {
      const resolved = getResolver ? resolveMcpPromptArguments(args, getResolver()) : null;
      const meta = resolved ? [mcpCallMeta(resolved)] : [];
      await onGet(prompt, resolved?.args ?? args, controller.signal, ...meta);
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      setRunning(false);
    }
  };

  return (
    <div className="flex flex-col h-full min-h-0">
      <div className="flex items-center justify-between gap-2 px-3 h-10 border-b border-sp-line shrink-0">
        <InvokeTitle name={prompt.name} />
        <InvokeActions
          running={running}
          onInvoke={handleGet}
          onCancel={() => abortRef.current?.abort()}
        />
      </div>
      <ScrollArea className="flex-1 min-h-0">
        <div className="p-3 space-y-3">
          {prompt.description && <p className="text-sp-12 text-sp-muted">{prompt.description}</p>}
          {fields.length === 0 ? (
            <div className="text-sp-12 text-sp-dim italic">This prompt takes no arguments.</div>
          ) : (
            fields.map((argument) => (
              <div key={argument.name} className="space-y-1.5">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="font-mono font-bold text-sp-12 text-sp-text">
                    {argument.name}
                  </span>
                  <span className="font-mono text-sp-11 text-sp-dim">string</span>
                  {argument.required && (
                    <span
                      className="inline-flex items-center px-1.5 h-4 rounded-sp-chip font-mono font-bold text-sp-9"
                      style={{
                        color: 'var(--color-danger)',
                        background: 'color-mix(in srgb, var(--color-danger) 14%, transparent)',
                      }}
                    >
                      REQUIRED
                    </span>
                  )}
                </div>
                {argument.description && (
                  <div className="text-sp-11-5 text-sp-muted">{argument.description}</div>
                )}
                <McpCompletableTextField
                  label={argument.name}
                  value={args[argument.name] ?? ''}
                  onChange={(value) => {
                    const next = { ...args, [argument.name]: value };
                    setArgs(next);
                    onArgumentsChange?.(next);
                  }}
                  complete={
                    onComplete
                      ? (value) => {
                          const { [argument.name]: _self, ...context } = args;
                          return onComplete(prompt.name, { name: argument.name, value }, context);
                        }
                      : undefined
                  }
                />
              </div>
            ))
          )}
        </div>
      </ScrollArea>
    </div>
  );
}

function InvokeActions({
  running,
  onInvoke,
  onCancel,
}: {
  running: boolean;
  onInvoke: () => void;
  onCancel: () => void;
}) {
  return (
    <div className="flex items-center gap-1.5 shrink-0">
      {running && (
        <Button
          variant="outline"
          size="sm"
          onClick={onCancel}
          className="h-7 px-3 text-sp-12 rounded-sp-btn"
        >
          <X className="h-3.5 w-3.5" />
          Cancel
        </Button>
      )}
      <Button
        variant="outline"
        size="sm"
        onClick={onInvoke}
        loading={running}
        className="h-7 px-3 text-sp-12 rounded-sp-btn"
      >
        <Play className="h-3.5 w-3.5" />
        Invoke
      </Button>
    </div>
  );
}

function InvokeTitle({ name }: { name: string }) {
  return (
    <div className="min-w-0 flex items-center gap-2">
      <Sparkles className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--color-warning)' }} />
      <span
        className="font-mono font-bold text-sp-13 truncate"
        style={{ color: 'var(--sp-accent)' }}
      >
        {name}
      </span>
    </div>
  );
}

function EmptyMcpInvokeForm({ tab }: { tab: McpInvokeTab }) {
  const hint =
    tab === 'resources'
      ? 'Select a resource from the list and press Read'
      : tab === 'templates'
        ? 'Select a resource template to fill in its parameters'
        : tab === 'log'
          ? 'The latest call appears in the Result panel'
          : tab === 'events'
            ? 'Server notifications stream into the Events list'
            : 'Choose a tool or prompt from the catalog';
  return (
    <ResponseEmptyState
      icon={<MousePointerClick className="h-4 w-4 text-sp-muted" aria-hidden="true" />}
      message={hint}
    />
  );
}
