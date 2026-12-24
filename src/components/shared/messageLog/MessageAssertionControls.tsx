import { FlaskConical } from 'lucide-react';
import { type ReactNode, useEffect, useState } from 'react';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { ToggleField } from '@/components/ui/spatial';
import type {
  MessageAssertionConfig,
  MessageAssertionResult,
} from '@/lib/shared/streaming/messageAssertionState';
import { cn } from '@/lib/shared/utils';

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
 * Popover editor for the per-message assertion script run on every received
 * frame / event / message of a streaming connection (#931, #936).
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
  /** Singular noun for labels: "frame", "event", "message". */
  noun?: string;
  /** Placeholder script. */
  example?: string;
  /** Protocol-specific note on what the script sees (metadata headers). */
  hint?: ReactNode;
}) {
  const enabled = config?.enabled ?? false;
  const [draft, setDraft] = useState(config?.script ?? '');
  useEffect(() => setDraft(config?.script ?? ''), [config?.script]);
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
          title={`Assertion script run on every received ${noun}`}
          className={cn(
            'inline-flex h-7 w-7 items-center justify-center rounded-sp-btn hover:bg-sp-hover hover:text-sp-text',
            enabled ? 'text-sp-accent' : 'text-sp-muted'
          )}
        >
          <FlaskConical className="h-3.5 w-3.5" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-96 space-y-2 p-3">
        <div className="flex items-center gap-2">
          <span className="text-sp-13 font-medium text-sp-text">{title}</span>
          <div className="flex-1" />
          <span className="text-sp-11 text-sp-muted">Enabled</span>
          <ToggleField
            size="sm"
            checked={enabled}
            onChange={(next) => onChange({ enabled: next, script: draft })}
            ariaLabel={`Enable ${noun} assertions`}
          />
        </div>
        <p className="text-sp-11 text-sp-dim">
          Runs in the script sandbox for each received {noun}. Use{' '}
          <code className="font-mono">pm.response.text()</code> /{' '}
          <code className="font-mono">pm.response.json()</code> with{' '}
          <code className="font-mono">pm.test</code> and{' '}
          <code className="font-mono">pm.expect</code>. Results show in the log.
          {hint ? <> {hint}</> : null}
        </p>
        <textarea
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

/** Compact pass/fail tag for a log row. */
export function MessageAssertionBadge({ result }: { result: MessageAssertionResult | undefined }) {
  if (!result) return null;
  const passed = result.tests.filter((t) => t.passed).length;
  const label =
    result.status === 'error'
      ? '! err'
      : `${result.status === 'passed' ? '✓' : '✗'} ${passed}/${result.tests.length}`;
  return (
    <span
      className="ml-2 inline-flex shrink-0 items-center rounded-sp-chip px-1 font-mono text-sp-11"
      style={{
        color: TONE[result.status],
        background: `color-mix(in srgb, ${TONE[result.status]} 14%, transparent)`,
      }}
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
    <ul className="mb-2 space-y-0.5 font-mono text-sp-11" aria-label="Assertion results">
      {result.tests.map((test, index) => (
        <li key={index} style={{ color: test.passed ? TONE.passed : TONE.failed }}>
          {test.passed ? '✓' : '✗'} {test.name}
          {test.error ? ` — ${test.error}` : ''}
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
