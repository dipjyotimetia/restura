import { REASONING_EFFORTS } from '@shared/protocol/ai/types';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { type EffortChoice, isEffortChoice } from '../lib/generationOptions';

const EFFORT_HELP =
  'Sent to Claude, OpenAI, Azure OpenAI and OpenRouter; other providers ignore it. Lower effort on a newer model often matches an older model at high effort for less.';

/**
 * Reasoning effort and "reply must match this JSON Schema" controls, shared by
 * the Playground and Evals so both send what production sends.
 */
export function GenerationOptions({
  idPrefix,
  effort,
  onEffortChange,
  schemaText,
  onSchemaTextChange,
  schemaError,
}: {
  idPrefix: string;
  effort: EffortChoice;
  onEffortChange: (effort: EffortChoice) => void;
  schemaText: string;
  onSchemaTextChange: (text: string) => void;
  schemaError: string | null;
}) {
  return (
    <div className="space-y-3">
      <EffortSelect id={`${idPrefix}-effort`} effort={effort} onChange={onEffortChange} />
      <div className="space-y-1.5">
        <Label htmlFor={`${idPrefix}-schema`} className="sp-label">
          Reply must match JSON Schema (optional)
        </Label>
        <Textarea
          id={`${idPrefix}-schema`}
          value={schemaText}
          onChange={(event) => onSchemaTextChange(event.target.value)}
          rows={4}
          spellCheck={false}
          placeholder='{"type":"object","properties":{"status":{"type":"integer"}},"required":["status"],"additionalProperties":false}'
          aria-invalid={schemaError ? true : undefined}
          className="font-mono text-xs md:text-xs"
        />
        {schemaError ? (
          <p className="text-sp-11 text-destructive">Invalid schema: {schemaError}</p>
        ) : (
          <p className="text-sp-11 text-sp-dim">
            Uses the provider&apos;s structured output, so the reply is valid JSON for this schema.
            Bedrock ignores it.
          </p>
        )}
      </div>
    </div>
  );
}

/** The reasoning effort picker on its own (Evals has no schema box). */
export function EffortSelect({
  id,
  effort,
  onChange,
}: {
  id: string;
  effort: EffortChoice;
  onChange: (effort: EffortChoice) => void;
}) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id} className="sp-label">
        Reasoning effort
      </Label>
      <select
        id={id}
        value={effort}
        title={EFFORT_HELP}
        onChange={(event) => {
          const value = event.target.value;
          if (isEffortChoice(value)) onChange(value);
        }}
        className="block h-8 w-40 rounded-sp-btn border border-sp-line bg-sp-field px-2 text-sp-12 text-sp-text outline-none focus-visible:border-sp-accent focus-visible:ring-1 focus-visible:ring-sp-accent"
      >
        <option value="">Provider default</option>
        {REASONING_EFFORTS.map((level) => (
          <option key={level} value={level}>
            {level}
          </option>
        ))}
      </select>
      <p className="text-sp-11 text-sp-dim">{EFFORT_HELP}</p>
    </div>
  );
}
