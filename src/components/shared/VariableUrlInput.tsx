import type React from 'react';
import { useEffect, useLayoutEffect, useRef } from 'react';
import { useVariableHover } from '@/components/shared/VariableHover';
import { VariableInput } from '@/components/shared/VariableInput';
import { hasVariableToken, VariableText } from '@/components/ui/spatial';
import { useVariableStatus, type VariableScope } from '@/hooks/useVariableStatus';
import { ECHO_URLS } from '@/lib/shared/echo-defaults';
import { focusUrlIfRequested } from '@/lib/shared/urlFocus';
import { cn } from '@/lib/shared/utils';

/** What new tabs start with. */
const EXAMPLE_URLS: ReadonlySet<string> = new Set(Object.values(ECHO_URLS));

interface VariableUrlInputProps
  extends Omit<React.InputHTMLAttributes<HTMLInputElement>, 'value' | 'className'> {
  value: string;
  onValueChange: (value: string) => void;
  /** Which resolver the URL feeds; the overlay and suggestions match its scopes. */
  variableScope?: VariableScope;
  /** Frame (border, background, height) — on the wrapper, not the input. */
  className?: string;
  /** Font, size and padding — applied to both the input and the overlay so they align. */
  textClassName?: string;
  /** Show the raw text in an error colour and skip the overlay. */
  invalid?: boolean;
}

/**
 * A URL field with `{{variable}}` autocomplete, a resolved/unresolved highlight
 * overlay, and hover cards — the HTTP URL bar's field, shared by every protocol.
 */
export function VariableUrlInput({
  value,
  onValueChange,
  variableScope = 'request',
  className,
  textClassName,
  invalid = false,
  onPaste,
  onMouseDown,
  onMouseUp,
  onContextMenu,
  ...inputProps
}: VariableUrlInputProps) {
  const getStatus = useVariableStatus(variableScope);
  const hover = useVariableHover(variableScope);
  const overlay = hasVariableToken(value) && !invalid;
  const inputRef = useRef<HTMLInputElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);

  // A new tab starts with the cursor in its URL. Checked after every render: the
  // same field is reused across tabs, and the first check consumes the request.
  useEffect(() => focusUrlIfRequested(inputRef.current));

  // A URL longer than the field scrolls inside the input; the overlay follows,
  // or the drawn text and the caret drift apart.
  const syncScroll = () => {
    if (overlayRef.current && inputRef.current) {
      overlayRef.current.scrollLeft = inputRef.current.scrollLeft;
    }
  };
  useLayoutEffect(syncScroll);

  // The first click into a new tab's example URL selects it, as in a browser's
  // address bar, so a pasted URL replaces it instead of landing inside.
  const firstClickAt = useRef<number | null>(null);
  const selectExample = (input: HTMLInputElement, x: number | null) => {
    const from = firstClickAt.current;
    firstClickAt.current = null;
    if (from === null) return;
    // Dragging selects a part of it. The browser still places its caret after this.
    if (x === null || Math.abs(x - from) < 4) setTimeout(() => input.select(), 0);
  };

  const pasteOneLine = (event: React.ClipboardEvent<HTMLInputElement>) => {
    onPaste?.(event);
    if (event.defaultPrevented) return;
    const text = event.clipboardData.getData('text');
    const url = text.replace(/\s*[\r\n]+\s*/g, '').trim();
    if (url === text) return;
    // A URL wrapped over two lines in a mail or a terminal: the field would keep
    // a space where the line broke.
    event.preventDefault();
    const input = event.currentTarget;
    const from = input.selectionStart ?? value.length;
    const to = input.selectionEnd ?? from;
    onValueChange(value.slice(0, from) + url + value.slice(to));
    const caret = from + url.length;
    setTimeout(() => input.setSelectionRange(caret, caret), 0);
  };

  return (
    <div
      className={cn('relative flex min-w-0 items-center', className)}
      onMouseMove={hover.onMouseMove}
      onMouseLeave={hover.onMouseLeave}
    >
      {hover.card}
      <VariableInput
        rawInput
        type="text"
        spellCheck={false}
        {...inputProps}
        ref={inputRef}
        onScroll={syncScroll}
        onPaste={pasteOneLine}
        onMouseDown={(event) => {
          const example = event.currentTarget !== document.activeElement && EXAMPLE_URLS.has(value);
          firstClickAt.current = example ? event.clientX : null;
          onMouseDown?.(event);
        }}
        onMouseUp={(event) => {
          selectExample(event.currentTarget, event.clientX);
          onMouseUp?.(event);
        }}
        onContextMenu={(event) => {
          selectExample(event.currentTarget, null);
          onContextMenu?.(event);
        }}
        value={value}
        onValueChange={onValueChange}
        variableScope={variableScope}
        aria-invalid={invalid || undefined}
        className={cn(
          'h-full w-full bg-transparent outline-none font-mono tabular-nums caret-sp-accent placeholder:text-sp-dim',
          textClassName,
          invalid ? 'text-danger' : 'text-sp-text',
          // Glyphs go transparent only when the overlay draws them instead.
          overlay && 'text-transparent'
        )}
      />
      {overlay && (
        <div
          ref={overlayRef}
          aria-hidden="true"
          className={cn(
            'pointer-events-none absolute inset-0 flex items-center overflow-hidden',
            textClassName
          )}
        >
          <VariableText
            text={value}
            getStatus={getStatus}
            className="whitespace-pre font-mono tabular-nums text-sp-text"
          />
        </div>
      )}
    </div>
  );
}
