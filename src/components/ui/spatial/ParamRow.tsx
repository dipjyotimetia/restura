import { X } from 'lucide-react';
import { useVariableHover } from '@/components/shared/VariableHover';
import { VariableInput } from '@/components/shared/VariableInput';
import type { VariableScope } from '@/hooks/useVariableStatus';
import { cn } from '@/lib/shared/utils';
import { ComboboxInput, type ComboboxSuggestion } from './ComboboxInput';
import { ToggleField } from './ToggleField';
import { hasVariableToken, type VariableStatus, VariableText } from './VariableText';

export interface ParamRowData {
  id: string;
  enabled: boolean;
  key: string;
  value: string;
  description?: string;
}

export interface ParamRowProps {
  row: ParamRowData;
  onChange: (next: ParamRowData) => void;
  onRemove?: (id: string) => void;
  showVariableHighlight?: boolean;
  /** Which resolver the row feeds; scopes `{{var}}` suggestions and hover cards. */
  variableScope?: VariableScope;
  /** Singular noun for accessible names ('parameter', 'header'). */
  itemLabel?: string;
  /**
   * Classifies `{{var}}` references in the value column so unresolved ones get
   * the warning style. Forwarded to the {{var}} overlay; only consulted when
   * `showVariableHighlight` is set. Omit to render every token amber.
   */
  getStatus?: (varName: string) => VariableStatus;
  className?: string;
  inputRef?: React.Ref<HTMLInputElement>;
  /**
   * Suggestions for the KEY column. When set, the key input becomes a
   * combobox; selecting a suggestion that comes with a paired default value
   * auto-fills the value column when it's empty. When undefined, the row
   * renders a plain <input> (current behaviour — used by Params).
   */
  keySuggestions?: ReadonlyArray<ComboboxSuggestion>;
  /**
   * Resolves value-column suggestions for the current KEY. Called per render
   * with the row's current key; return `undefined` or an empty list to fall
   * back to a plain <input>. Used for header value suggestions
   * (Content-Type → application/json, …).
   */
  valueSuggestionsFor?: (key: string) => ReadonlyArray<string> | undefined;
  /**
   * The key is derived elsewhere (path variables: from the URL's `:name`
   * segments) — shown as read-only text, and the row has no remove button.
   */
  keyReadOnly?: boolean;
  /**
   * 1-based row number. When set, the key / value / description inputs carry
   * it in their accessible names ("Header key, row 2") so screen-reader users
   * can tell otherwise identical inputs apart.
   */
  position?: number;
  /** Set when an enabled row is not used: shown as "not sent", with this as the reason. */
  unsentReason?: string | undefined;
}

const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** Shared by the header, rows and ghost row. A phone drops the description column. */
export const PARAM_GRID = 'grid-cols-[26px_1fr_1fr_1fr_26px] max-sm:grid-cols-[36px_2fr_3fr_36px]';
/** On every cell of the description column. */
export const PARAM_DESCRIPTION_CELL = 'max-sm:hidden';
/**
 * On every field in a cell. The rows touch the edges of a pane that scrolls, which
 * cuts off an outline drawn round the field, so it is drawn inside.
 */
export const PARAM_FIELD_FOCUS = 'focus-visible:-outline-offset-2!';

/** "Remove header Accept" — names the row so screen-reader users know which one goes. */
function removeLabelFor(key: string, itemLabel: string | undefined): string {
  const trimmed = key.trim();
  if (trimmed) return `Remove ${itemLabel ? `${itemLabel} ` : ''}${trimmed}`;
  return itemLabel ? `Remove empty ${itemLabel}` : 'Remove row';
}

export function ParamRow({
  row,
  onChange,
  onRemove,
  showVariableHighlight,
  variableScope = 'request',
  itemLabel = 'parameter',
  getStatus,
  className,
  inputRef,
  keySuggestions,
  valueSuggestionsFor,
  keyReadOnly = false,
  position,
  unsentReason,
}: ParamRowProps) {
  const removeLabel = removeLabelFor(row.key, itemLabel);
  const rowSuffix = position !== undefined ? `, row ${position}` : '';
  const keyLabel = `${capitalize(itemLabel)} key${rowSuffix}`;
  const valueLabel = `${capitalize(itemLabel)} value${rowSuffix}`;
  const baseInput = cn(
    'bg-transparent text-sp-text font-mono text-sp-12 w-full px-2 py-1 focus:bg-sp-hover transition-colors',
    PARAM_FIELD_FOCUS
  );

  const valueOptions = valueSuggestionsFor?.(row.key);
  const valueSuggestions: ReadonlyArray<ComboboxSuggestion> | undefined =
    valueOptions && valueOptions.length > 0 ? valueOptions.map((v) => ({ value: v })) : undefined;

  // When the value holds a complete `{{var}}`, hide the raw input glyphs so only
  // the highlight overlay shows (avoids double-rendering the text). Gated on a
  // real token — a half-typed `{{` keeps the raw input visible.
  const showValueOverlay = !!showVariableHighlight && hasVariableToken(row.value);
  const variableHover = useVariableHover(variableScope);
  const valueInputClass = cn(baseInput, showValueOverlay && 'text-transparent caret-sp-accent');

  const renderKey = () => {
    if (keyReadOnly) {
      return (
        <input
          ref={inputRef}
          readOnly
          value={row.key}
          aria-label={keyLabel}
          className={cn(baseInput, 'text-sp-muted cursor-default focus:bg-transparent')}
        />
      );
    }
    if (!keySuggestions || keySuggestions.length === 0) {
      return (
        <VariableInput
          ref={inputRef}
          rawInput
          variableScope={variableScope}
          value={row.key}
          onValueChange={(val) => onChange({ ...row, key: val })}
          aria-label={keyLabel}
          className={baseInput}
        />
      );
    }
    return (
      <ComboboxInput
        ref={inputRef}
        value={row.key}
        onChange={(next) => onChange({ ...row, key: next })}
        onSelectSuggestion={(s) => {
          // If the value column is empty and the just-selected key has known
          // default values, auto-fill the first one (mirrors Insomnia's UX).
          // Resolve against the suggestion's own value, not row.key — onChange
          // hasn't flushed yet so row.key is the previous value.
          const defaults = valueSuggestionsFor?.(s.value);
          const firstValue = defaults?.[0];
          if (!row.value && firstValue) {
            onChange({ ...row, key: s.value, value: firstValue });
          }
        }}
        suggestions={keySuggestions}
        aria-label={keyLabel}
        inputClassName={baseInput}
      />
    );
  };

  const renderValue = () => {
    if (!valueSuggestions) {
      return (
        <VariableInput
          rawInput
          variableScope={variableScope}
          value={row.value}
          onValueChange={(val) => onChange({ ...row, value: val })}
          aria-label={valueLabel}
          className={valueInputClass}
        />
      );
    }
    return (
      <ComboboxInput
        value={row.value}
        onChange={(next) => onChange({ ...row, value: next })}
        suggestions={valueSuggestions}
        aria-label={valueLabel}
        inputClassName={valueInputClass}
      />
    );
  };

  return (
    <div
      className={cn(
        PARAM_GRID,
        'group grid items-stretch border-b border-sp-line transition-colors',
        'hover:bg-sp-hover',
        !row.enabled && 'opacity-55',
        className
      )}
    >
      <div className="flex items-center justify-center py-0.5">
        <ToggleField
          checked={row.enabled}
          onChange={(enabled) => onChange({ ...row, enabled })}
          size="sm"
          ariaLabel={`Enable ${itemLabel}`}
        />
      </div>
      <div className="border-l border-sp-line/40 flex items-center min-w-0">{renderKey()}</div>
      <div
        className="relative border-l border-sp-line/40 flex items-center min-w-0"
        {...(showValueOverlay && {
          onMouseMove: variableHover.onMouseMove,
          onMouseLeave: variableHover.onMouseLeave,
        })}
      >
        {renderValue()}
        {row.enabled && unsentReason && (
          <span
            role="note"
            title={unsentReason}
            aria-label={`Not sent: ${unsentReason}`}
            className="mr-1.5 shrink-0 cursor-help rounded-sp-chip bg-warning/10 px-1.5 text-sp-11 text-warning"
          >
            not sent
          </span>
        )}
        {showValueOverlay && variableHover.card}
        {showValueOverlay && (
          <div
            aria-hidden="true"
            className="absolute inset-0 pointer-events-none flex items-center px-2 overflow-hidden"
          >
            <VariableText
              text={row.value}
              {...(getStatus && { getStatus })}
              className="font-mono text-sp-12 text-sp-text whitespace-pre"
            />
          </div>
        )}
      </div>
      <div
        className={cn(
          'border-l border-sp-line/40 flex items-center min-w-0',
          PARAM_DESCRIPTION_CELL
        )}
      >
        <input
          aria-label={`Description${rowSuffix}`}
          value={row.description ?? ''}
          onChange={(e) => onChange({ ...row, description: e.target.value })}
          className={cn(
            'bg-transparent text-sp-muted text-sp-11-5 w-full px-2 py-1 focus:bg-sp-hover transition-colors',
            PARAM_FIELD_FOCUS
          )}
        />
      </div>
      <div className="flex items-center justify-center py-0.5">
        {!keyReadOnly && (
          <button
            type="button"
            onClick={() => onRemove?.(row.id)}
            className="text-sp-dim opacity-0 pointer-coarse:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100 hover:text-sp-text p-0.5 pointer-coarse:p-2 rounded-sp-chip hover:bg-sp-line-strong transition-opacity focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sp-accent/40"
            aria-label={removeLabel}
          >
            <X size={12} />
          </button>
        )}
      </div>
    </div>
  );
}
