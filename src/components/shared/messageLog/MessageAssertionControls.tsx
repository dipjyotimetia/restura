import { FlaskConical } from 'lucide-react';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { HelpTip, ToggleField } from '@/components/ui/spatial';
import type {
  MessageAssertionConfig,
  MessageAssertionResult,
} from '@/lib/shared/streaming/messageAssertionState';
import { cn } from '@/lib/shared/utils';
import { LOG_ICON_BUTTON } from './MessageLogControls';

const DEFAULT_EXAMPLE = `pm.test('message is JSON with a type', () => {
  const message = pm.response.json();
  pm.expect(message).to.have.property('type');
});`;

const TONE: Record<MessageAssertionResult['status'], string> = {
  passed: 'var(--color-success)',
  failed: 'var(--color-danger)',
  error: 'var(--color-warning)',
};

const capitalize = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);

/**
 * Popover editor for the assertion script run on every received message of a
 * streaming connection (#931, #936).
 */
export function MessageAssertionButton({
  config,
  onChange,
  noun = 'message',
  example = DEFAULT_EXAMPLE,
  hint,
}: {
  config: MessageAssertionConfig | undefined;
  onChange: (config: MessageAssertionConfig) => void;
  noun?: 'message' | 'event';
  /** Placeholder script. */
  example?: string;
  /** Protocol-specific note on what the script sees (metadata headers). */
  hint?: ReactNode;
}) {
  const enabled = config?.enabled ?? false;
  const [draft, setDraft] = useState(config?.script ?? '');
  useEffect(() => setDraft(config?.script ?? ''), [config?.script]);
  const editorRef = useRef<HTMLTextAreaElement>(null);
  const title = `${capitalize(noun)} assertions`;
  const saveDraft = () => {
    if (draft !== (config?.script ?? '')) onChange({ enabled, script: draft });
  };

  return (
    // Escape closes without a blur, so the edit is saved here too.
    <Popover onOpenChange={(open) => !open && saveDraft()}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={title}
          title={title}
          className={cn(LOG_ICON_BUTTON, enabled && 'text-sp-accent')}
        >
          <FlaskConical className="h-3.5 w-3.5" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        className="w-96 space-y-2 p-3"
        // The script, not the help button, which would open its tip on focus.
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          editorRef.current?.focus();
        }}
      >
        <div className="flex items-center gap-1">
          <span className="text-sp-13 font-medium text-sp-text">{title}</span>
          <HelpTip label={title.toLowerCase()}>
            This script runs on each received {noun}. Read it with{' '}
            <code className="font-mono">pm.response.text()</code> or{' '}
            <code className="font-mono">pm.response.json()</code>, and check it with{' '}
            <code className="font-mono">pm.test</code> and{' '}
            <code className="font-mono">pm.expect</code>.{hint ? <> {hint}</> : null}
          </HelpTip>
          <div className="ml-auto flex">
            <ToggleField
              checked={enabled}
              onChange={(next) => onChange({ enabled: next, script: draft })}
              ariaLabel={`Enable ${noun} assertions`}
            />
          </div>
        </div>
        <textarea
          ref={editorRef}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={saveDraft}
          placeholder={example}
          aria-label={`${capitalize(noun)} assertion script`}
          spellCheck={false}
          rows={8}
          className="block w-full resize-y rounded-sp-btn border border-sp-line bg-sp-field p-2 font-mono text-sp-12 text-sp-text outline-none focus-visible:border-sp-accent focus-visible:ring-1 focus-visible:ring-sp-accent placeholder:text-sp-dim"
        />
      </PopoverContent>
    </Popover>
  );
}

/** Pass/fail result of a log row. */
export function MessageAssertionBadge({ result }: { result: MessageAssertionResult | undefined }) {
  if (!result) return null;
  const passed = result.tests.filter((t) => t.passed).length;
  const label =
    result.status === 'error'
      ? 'Script error'
      : `${result.status === 'passed' ? '✓' : '✗'} ${passed}/${result.tests.length}`;
  return (
    <span
      className="ml-2 shrink-0 font-mono text-sp-11"
      style={{ color: TONE[result.status] }}
      title={`Assertions ${result.status}`}
      data-testid="message-assertion-badge"
    >
      {label}
    </span>
  );
}

/** Per-test breakdown for the selected-message panel. */
export function MessageAssertionDetails({
  result,
}: {
  result: MessageAssertionResult | undefined;
}) {
  if (!result) return null;
  return (
    <ul className="space-y-0.5 text-sp-12" aria-label="Assertion results">
      {result.tests.map((test, index) => (
        <li key={index} style={{ color: test.passed ? TONE.passed : TONE.failed }}>
          {test.passed ? '✓' : '✗'} {test.name}
          {test.error ? `: ${test.error}` : ''}
        </li>
      ))}
      {result.status === 'error' &&
        result.errors.map((error, index) => (
          <li key={`e${index}`} style={{ color: TONE.error }}>
            ! {error}
          </li>
        ))}
    </ul>
  );
}
