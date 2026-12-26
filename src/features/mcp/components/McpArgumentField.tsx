import { CodeEditorFrame, HelpTip, TextField } from '@/components/ui/spatial';
import { Switch } from '@/components/ui/switch';
import { useMcpCompletionField } from '@/features/mcp/components/McpCompletionSuggestions';
import type { McpCompleteFn } from '@/features/mcp/hooks/useMcpCompletion';
import { roundedNumberNote } from '@/lib/shared/numberPrecision';

export interface McpArgumentField {
  name: string;
  type: string;
  required: boolean;
  description?: string;
  isComplex: boolean;
  /** Mask the value and warn: the name/format suggests a secret (MCP elicitation). */
  sensitive?: boolean;
  /** Allowed values (JSON Schema `enum`), rendered as a select. */
  enumValues?: string[];
  /** Names to show for `enumValues`, parallel to it. */
  enumLabels?: string[];
  /** The original typed enum values, parallel to `enumValues`. */
  enumValueTypes?: Array<string | number | boolean>;
  /** Number bounds (JSON Schema `minimum` / `maximum`). */
  minimum?: number;
  maximum?: number;
  /** JSON Schema `default`, used to prefill an unsaved form. */
  defaultValue?: unknown;
}

/** Range error for a parsed number, or null. */
export function mcpNumberRangeError(field: McpArgumentField, value: unknown): string | null {
  if (typeof value !== 'number') return null;
  if (field.minimum !== undefined && value < field.minimum) {
    return `Must be at least ${field.minimum}.`;
  }
  if (field.maximum !== undefined && value > field.maximum) {
    return `Must be at most ${field.maximum}.`;
  }
  return null;
}

const SELECT_CLASS =
  'h-8 w-full rounded-sp-btn border border-sp-line bg-sp-field px-2 text-sp-12 text-sp-text outline-none focus-visible:ring-2 focus-visible:ring-[var(--sp-accent-tint-33)]';

/** "integer, 1 to 10": what a value may be, in one line beside the name. */
function describeValue(field: McpArgumentField): string {
  const { type, minimum: min, maximum: max } = field;
  if (min !== undefined && max !== undefined) return `${type}, ${min} to ${max}`;
  if (min !== undefined) return `${type}, at least ${min}`;
  if (max !== undefined) return `${type}, at most ${max}`;
  return type;
}

interface McpArgumentFieldProps {
  field: McpArgumentField;
  value: string;
  error?: string;
  onChange: (value: string) => void;
  /** `completion/complete` lookup (prompt / resource-template arguments only). */
  complete?: McpCompleteFn | undefined;
  /** Print the description instead of offering it in a tip: a server's question to the user. */
  showDescription?: boolean;
}

export function McpArgumentField({
  field,
  value,
  error,
  onChange,
  complete,
  showDescription = false,
}: McpArgumentFieldProps) {
  const completion = useMcpCompletionField(complete, value, onChange);
  // Text goes out as typed; every other type is parsed.
  const parsesNumbers = field.isComplex || field.type === 'number' || field.type === 'integer';
  const roundedNote = parsesNumbers ? roundedNumberNote(value) : null;
  return (
    <div className="space-y-1.5">
      <div className="flex min-h-5 flex-wrap items-center gap-x-2 text-sp-11 text-sp-muted">
        <span className="font-mono font-semibold text-sp-12 text-sp-text">{field.name}</span>
        <span>{describeValue(field)}</span>
        {field.required && <span>required</span>}
        {field.description && !showDescription && (
          <HelpTip label={field.name}>{field.description}</HelpTip>
        )}
      </div>
      {field.description && showDescription && (
        <div className="text-sp-12 text-sp-muted">{field.description}</div>
      )}
      {field.enumValues && field.enumValues.length > 0 ? (
        <select
          aria-label={field.name}
          aria-invalid={error !== undefined}
          aria-describedby={error ? `${field.name}-error` : undefined}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          className={SELECT_CLASS}
        >
          {(!field.required || !field.enumValues.includes(value)) && (
            <option value="">{field.required ? 'Choose…' : 'Not set'}</option>
          )}
          {field.enumValues.map((option, index) => (
            <option key={option} value={option}>
              {field.enumLabels?.[index] ?? option}
            </option>
          ))}
        </select>
      ) : field.type === 'boolean' ? (
        <div className="flex items-center gap-2">
          <Switch
            aria-label={field.name}
            aria-invalid={error !== undefined}
            aria-describedby={error ? `${field.name}-error` : undefined}
            checked={value === 'true'}
            onCheckedChange={(checked) => onChange(checked ? 'true' : 'false')}
          />
          {value !== 'true' && value !== 'false' && (
            <span className="text-sp-12 text-sp-muted">Not set</span>
          )}
        </div>
      ) : field.isComplex ? (
        <CodeEditorFrame gutter={false} className="min-h-[100px]">
          <textarea
            aria-label={field.name}
            aria-invalid={error !== undefined}
            aria-describedby={error ? `${field.name}-error` : undefined}
            value={value}
            onChange={(event) => onChange(event.target.value)}
            spellCheck={false}
            className="w-full h-full min-h-[80px] bg-transparent outline-none resize-y font-mono text-sp-12 text-sp-text placeholder:text-sp-dim"
            placeholder={field.type === 'array' ? '[]' : field.type === 'json' ? 'JSON' : '{}'}
          />
        </CodeEditorFrame>
      ) : (
        <TextField
          mono
          size="md"
          value={value}
          onChange={(event) => onChange(event.target.value)}
          aria-invalid={error !== undefined}
          aria-describedby={error ? `${field.name}-error` : undefined}
          aria-label={field.name}
          {...(field.sensitive ? { type: 'password', autoComplete: 'off' } : {})}
          {...(field.type === 'number' || field.type === 'integer'
            ? {
                // A text box, not type="number": it has to accept a `{{var}}`
                // token (#890). Bounds are checked on Invoke and described below.
                inputMode: field.type === 'integer' ? ('numeric' as const) : ('decimal' as const),
              }
            : {})}
          className="w-full"
          {...completion.focusProps}
        />
      )}
      {field.sensitive && (
        <p className="text-sp-11-5 text-warning" role="note">
          This looks like a secret. Restura never needs you to type passwords or keys here.
        </p>
      )}
      {roundedNote && (
        <p className="text-sp-11-5 text-warning" role="note">
          {roundedNote}
        </p>
      )}
      {!field.isComplex && !field.enumValues && field.type !== 'boolean' && completion.suggestions}
      {error && (
        <p id={`${field.name}-error`} className="text-sp-11-5 text-danger" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
