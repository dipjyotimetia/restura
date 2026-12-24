'use client';

import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import {
  checkHttpMethod,
  isKnownHttpMethod,
  KNOWN_HTTP_METHODS,
} from '@shared/protocol/http-method';
import { ChevronDown, Code2, Download, Link2, Send } from 'lucide-react';
import { useId, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { TargetBarIconButton } from '@/components/shared/TargetBarIconButton';
import { UnresolvedVariablesChip } from '@/components/shared/UnresolvedVariablesChip';
import { VariableUrlInput } from '@/components/shared/VariableUrlInput';
import { Button } from '@/components/ui/button';
import { leaveSendShortcut } from '@/components/ui/leaveSendShortcut';
import { Floater, MethodChip } from '@/components/ui/spatial';
import { PrimaryAction } from '@/components/ui/spatial/PrimaryAction';
import { ECHO_URLS } from '@/lib/shared/echo-defaults';
import { isKeyPress } from '@/lib/shared/ime';
import { modLabel } from '@/lib/shared/shortcuts';
import { cn } from '@/lib/shared/utils';
import type { HttpMethod, KnownHttpMethod } from '@/types';
import { describeUrlProblem } from '../lib/urlProblem';
import { looksLikeCurl } from '../lib/urlQuery';

// The preset list is the shared method policy's well-known set (#857) —
// anything else goes through the free-text CustomMethodField below.
const HTTP_METHODS: ReadonlyArray<KnownHttpMethod> = KNOWN_HTTP_METHODS;

// Mirrors MethodChip's method→token map so a method renders the same color in
// the URL bar and its chip (single --color-method-* family, not the semantic
// status tokens).
const METHOD_TEXT: Record<KnownHttpMethod, string> = {
  GET: 'var(--color-method-get)',
  POST: 'var(--color-method-post)',
  PUT: 'var(--color-method-put)',
  PATCH: 'var(--color-method-patch)',
  DELETE: 'var(--color-method-delete)',
  HEAD: 'var(--color-method-head)',
  OPTIONS: 'var(--color-method-options)',
};

interface UrlBarProps {
  method: HttpMethod;
  url: string;
  isLoading: boolean;
  onMethodChange: (method: HttpMethod) => void;
  onUrlChange: (url: string) => void;
  /** Handle a pasted cURL command; return false to let the plain paste through. */
  onPasteCurl?: (command: string) => boolean;
  onSend: () => void;
  /** Send and save the body to a file. Absent where the platform cannot. */
  onDownload?: () => void;
  onCancel: () => void;
  onOpenCodeGen: () => void;
  /**
   * `{{vars}}` the request references (URL, params, headers, body, auth) that
   * won't resolve when sent. Shown as a warning chip by Send; never blocks it.
   */
  unresolvedVariables?: ReadonlyArray<string>;
}

/**
 * HTTP target bar: method chip + monospace URL field (with {{var}} highlight
 * overlay), unresolved-variable chip, code / copy icons and the shared
 * PrimaryAction (Send / Cancel), all inside one pill Floater.
 */
export function UrlBar({
  method,
  url,
  isLoading,
  onMethodChange,
  onUrlChange,
  onPasteCurl,
  onSend,
  onDownload,
  onCancel,
  onOpenCodeGen,
  unresolvedVariables = [],
}: UrlBarProps) {
  const [pickerOpen, setPickerOpen] = useState(false);
  // While focused, show exactly what the user typed: the store copy is
  // re-derived from url + params, which would drop a trailing "?" or "&"
  // mid-edit. The draft is discarded on blur.
  const [draft, setDraft] = useState<string | null>(null);
  const shownUrl = draft ?? url;
  // Derived from what's shown, so a URL that arrives invalid (opened from a
  // collection, imported, restored) is flagged on mount too, not only while
  // typing — with a specific reason rather than a generic "invalid".
  const urlError = useMemo(() => describeUrlProblem(shownUrl), [shownUrl]);

  const handleUrlChange = (next: string) => {
    setDraft(next);
    onUrlChange(next);
  };

  const copyUrl = async () => {
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      toast.success('URL copied');
    } catch {
      toast.error('Couldn’t copy the URL');
    }
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLInputElement>) => {
    const text = e.clipboardData.getData('text');
    if (!onPasteCurl || !looksLikeCurl(text)) return;
    if (onPasteCurl(text)) {
      e.preventDefault();
      setDraft(null);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    // VariableInput swallows Enter while its {{variable}} picker is open.
    if (!isKeyPress(e, 'Enter') || e.defaultPrevented) return;
    if (e.metaKey || e.ctrlKey) return; // Cmd/Ctrl+Enter is handled globally
    e.preventDefault();
    if (!isLoading && url && !urlError) onSend();
  };

  return (
    <div className="shrink-0">
      <Floater
        radius="pill"
        elevation="float"
        className="sp-target-bar flex items-center gap-2 px-2 h-11  min-w-0"
      >
        {/* Method chip + picker — Radix DropdownMenu portals the panel
            so it escapes the parent Floater's backdrop-filter stacking
            context (which otherwise traps a locally-positioned dropdown
            underneath the sibling SubTabBar). */}
        <DropdownMenu.Root open={pickerOpen} onOpenChange={setPickerOpen}>
          <DropdownMenu.Trigger asChild>
            <button
              type="button"
              aria-label={`HTTP method: ${method}`}
              onKeyDown={leaveSendShortcut}
              className="focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--sp-accent-glow-33)] rounded-sp-btn shrink-0"
            >
              <MethodChip method={method} hasPicker />
            </button>
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content
              align="start"
              sideOffset={8}
              className={cn(
                'z-50 w-40 rounded-sp-card sp-overlay overflow-hidden p-1',
                'data-[state=open]:animate-sp-fade-in'
              )}
            >
              {HTTP_METHODS.map((m) => (
                <DropdownMenu.Item
                  key={m}
                  onSelect={() => onMethodChange(m)}
                  className={cn(
                    'w-full px-2 py-1.5 rounded-sp-chip outline-none cursor-default',
                    'font-mono font-semibold text-sp-12 tabular-nums',
                    'data-[highlighted]:bg-sp-hover transition-colors',
                    m === method && 'bg-sp-active'
                  )}
                  style={{ color: METHOD_TEXT[m] }}
                >
                  {m === 'DELETE' ? 'DEL' : m}
                </DropdownMenu.Item>
              ))}
              <DropdownMenu.Separator className="my-1 h-px bg-sp-line" />
              <CustomMethodField
                initial={isKnownHttpMethod(method) ? '' : method}
                onCommit={(m) => {
                  onMethodChange(m);
                  setPickerOpen(false);
                }}
              />
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>

        {/* URL field with variable highlight overlay */}
        <VariableUrlInput
          value={shownUrl}
          onValueChange={handleUrlChange}
          onKeyDown={handleKeyDown}
          onPaste={handlePaste}
          onBlur={() => setDraft(null)}
          placeholder={ECHO_URLS.http}
          aria-label="Request URL"
          aria-describedby={urlError ? 'url-error' : undefined}
          invalid={!!urlError}
          className="sp-target-url flex-1 h-7"
          textClassName="px-1.5 text-sp-13"
        />

        <UnresolvedVariablesChip names={unresolvedVariables} />

        {/* Inline icon affordances */}
        <div className="flex items-center gap-0.5 shrink-0">
          <TargetBarIconButton
            onClick={onOpenCodeGen}
            disabled={!url}
            label="Generate code"
            icon={<Code2 className="h-3.5 w-3.5" aria-hidden="true" />}
          />
          <TargetBarIconButton
            onClick={() => void copyUrl()}
            disabled={!url}
            label="Copy URL"
            icon={<Link2 className="h-3.5 w-3.5" aria-hidden="true" />}
          />
        </div>

        <PrimaryAction
          state={isLoading ? 'busy' : 'idle'}
          label="Send"
          icon={<Send className="h-3.5 w-3.5" aria-hidden="true" />}
          shortcut={modLabel('↵')}
          onAction={onSend}
          onCancel={onCancel}
          disabled={!url || !!urlError}
          disabledReason={urlError || 'Enter a URL to send'}
          ariaLabel={{ idle: 'Send request', busy: 'Cancel request' }}
          {...(onDownload ? { className: 'rounded-r-none pr-2.5' } : {})}
        />
        {onDownload && (
          <SendMenu disabled={isLoading || !url || !!urlError} onDownload={onDownload} />
        )}
      </Floater>
      {urlError && (
        <p id="url-error" role="alert" className="mt-1 px-3 text-sp-11 text-danger font-medium">
          {urlError}
        </p>
      )}
    </div>
  );
}

/** The other ways to send, on a chevron joined to the Send button. */
function SendMenu({ disabled, onDownload }: { disabled: boolean; onDownload: () => void }) {
  const [open, setOpen] = useState(false);
  // aria-disabled, not disabled: focus stays here while the request it sent runs.
  return (
    <DropdownMenu.Root open={open && !disabled} onOpenChange={setOpen}>
      <DropdownMenu.Trigger asChild>
        <Button
          type="button"
          variant="cta"
          size="cta"
          aria-disabled={disabled || undefined}
          aria-label="More ways to send"
          onKeyDown={leaveSendShortcut}
          className="-ml-[7px] w-7 shrink-0 rounded-l-none border-l border-white/25 px-0 aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
        >
          <ChevronDown aria-hidden="true" />
        </Button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="end"
          sideOffset={8}
          className="z-50 w-64 rounded-sp-card sp-overlay overflow-hidden p-1 data-[state=open]:animate-sp-fade-in"
        >
          <DropdownMenu.Item
            onSelect={() => {
              // Radix skips its own close once the send has disabled the menu.
              setOpen(false);
              onDownload();
            }}
            className="flex w-full cursor-default items-start gap-2 rounded-sp-chip px-2 py-1.5 outline-none transition-colors data-[highlighted]:bg-sp-hover"
          >
            <Download className="mt-0.5 h-3.5 w-3.5 shrink-0 text-sp-muted" aria-hidden="true" />
            <span className="min-w-0">
              <span className="block text-sp-12 text-sp-text">Send and download</span>
              <span className="block text-sp-11 text-sp-dim">
                Save the response to a file, whatever its size
              </span>
            </span>
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

/**
 * Free-text method entry (#857). Any RFC 9110 token is accepted and committed
 * verbatim on Enter; CONNECT/TRACE/TRACK and non-tokens show an inline error. Keys
 * are stopped from bubbling so the menu's typeahead/arrow handling doesn't
 * steal them from the input.
 */
function CustomMethodField({
  initial,
  onCommit,
}: {
  initial: string;
  onCommit: (method: HttpMethod) => void;
}) {
  const [value, setValue] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const errorId = useId();

  const commit = () => {
    const trimmed = value.trim();
    if (!trimmed) return;
    const check = checkHttpMethod(trimmed);
    if (!check.ok) {
      setError(check.error);
      return;
    }
    setError(null);
    onCommit(check.method);
  };

  return (
    <div className="pt-0.5">
      <input
        type="text"
        value={value}
        onChange={(e) => {
          setValue(e.target.value);
          setError(null);
        }}
        // Prefilled with a custom method in use: typing replaces it.
        onFocus={(e) => e.target.select()}
        onKeyDown={(e) => {
          if (isKeyPress(e, 'Enter')) {
            e.preventDefault();
            commit();
          }
          if (e.key !== 'Escape') e.stopPropagation();
        }}
        placeholder="Custom…"
        aria-label="Custom HTTP method"
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errorId : undefined}
        spellCheck={false}
        autoComplete="off"
        className={cn(
          'w-full h-7 px-2 rounded-sp-chip bg-sp-surface-lo outline-none',
          'font-mono font-semibold text-sp-12 text-sp-text placeholder:text-sp-dim',
          'border border-sp-line focus:border-sp-accent',
          error && 'border-danger'
        )}
      />
      {error && (
        <p id={errorId} role="alert" className="mt-1 px-1 text-sp-11 text-danger">
          {error}
        </p>
      )}
    </div>
  );
}

export default UrlBar;
