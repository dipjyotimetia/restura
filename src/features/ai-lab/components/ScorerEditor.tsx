import { Plus, X } from 'lucide-react';
import { v4 as uuidv4 } from 'uuid';
import { DraftNumberInput } from '@/components/shared/DraftNumberInput';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { HelpTip } from '@/components/ui/spatial';
import { Textarea } from '@/components/ui/textarea';
import { type ModelOption, modelKey, parseModelKey } from '../lib/modelOptions';
import type { ModelRef, ScorerConfig, ScorerKind } from '../types';
import { FieldLabel } from './FieldLabel';
import { JudgeAnchorsEditor } from './JudgeAnchorsEditor';

const SCORER_KINDS: Array<{ kind: ScorerKind; label: string }> = [
  { kind: 'contains', label: 'Contains text' },
  { kind: 'regex', label: 'Regex match' },
  { kind: 'exact-match', label: 'Exact match' },
  { kind: 'json-valid', label: 'Valid JSON' },
  { kind: 'json-schema', label: 'JSON schema' },
  { kind: 'latency', label: 'Latency under (ms)' },
  { kind: 'cost', label: 'Cost under (USD)' },
  { kind: 'script', label: 'Script' },
  { kind: 'judge', label: 'LLM judge' },
  { kind: 'tool-call', label: 'Tool call' },
  { kind: 'pairwise', label: 'Better than the reference' },
];

export const SCORER_LABEL: Record<ScorerKind, string> = Object.fromEntries(
  SCORER_KINDS.map((scorer) => [scorer.kind, scorer.label])
) as Record<ScorerKind, string>;

function defaultScorer(kind: ScorerKind, judgeModel: ModelRef | undefined): ScorerConfig {
  const id = uuidv4();
  switch (kind) {
    case 'contains':
      return { id, kind, needle: '' };
    case 'regex':
      return { id, kind, pattern: '' };
    case 'exact-match':
      return { id, kind, expectedFrom: 'expected' };
    case 'json-valid':
      return { id, kind };
    case 'json-schema':
      return { id, kind, schema: '{\n  "type": "object"\n}' };
    case 'latency':
      return { id, kind, maxMs: 5000 };
    case 'cost':
      return { id, kind, maxUSD: 0.01 };
    case 'script':
      return {
        id,
        kind,
        // The model output is exposed as pm.response.text() (the synthetic
        // response wraps it as the body); pm.response.body is not the string.
        code: "pm.test('non-empty', () => pm.expect(pm.response.text().length).to.be.above(0));",
      };
    case 'judge':
      return {
        id,
        kind,
        judgeModel: judgeModel ?? { providerConfigId: '', model: '' },
        criteria: [
          { name: 'correctness', rubric: 'Is the answer correct and complete?', weight: 1 },
        ],
        passThreshold: 0.7,
        samples: 1,
      };
    case 'tool-call':
      return { id, kind, expectedTool: '', argsSchema: '' };
    case 'pairwise':
      return {
        id,
        kind,
        judgeModel: judgeModel ?? { providerConfigId: '', model: '' },
        baseline: 'reference',
        passThreshold: 0.5,
        swapPositions: true,
      };
  }
}

interface ScorerEditorProps {
  scorers: ScorerConfig[];
  modelOptions: ModelOption[];
  firstModelRef: ModelRef | undefined;
  onChange: (scorers: ScorerConfig[]) => void;
}

/** Configures scorers only; the parent owns the durable draft and run lifecycle. */
export function ScorerEditor({
  scorers,
  modelOptions,
  firstModelRef,
  onChange,
}: ScorerEditorProps) {
  const updateScorer = (id: string, patch: Partial<ScorerConfig>) =>
    onChange(
      scorers.map((scorer) =>
        scorer.id === id ? ({ ...scorer, ...patch } as ScorerConfig) : scorer
      )
    );

  return (
    <>
      <div className="mb-3 flex items-center justify-between gap-2">
        <FieldLabel>Scorers</FieldLabel>
        <Select
          value=""
          onValueChange={(kind) =>
            onChange([...scorers, defaultScorer(kind as ScorerKind, firstModelRef)])
          }
        >
          <SelectTrigger className="w-44">
            <SelectValue placeholder="Add scorer" />
          </SelectTrigger>
          <SelectContent>
            {SCORER_KINDS.map((scorer) => (
              <SelectItem key={scorer.kind} value={scorer.kind}>
                {scorer.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div className="space-y-2">
        {scorers.map((scorer) => (
          <ScorerRow
            key={scorer.id}
            scorer={scorer}
            modelOptions={modelOptions}
            onChange={(patch) => updateScorer(scorer.id, patch)}
            onRemove={() => onChange(scorers.filter((candidate) => candidate.id !== scorer.id))}
          />
        ))}
        {scorers.length === 0 && (
          <p className="text-sp-12 text-sp-muted">
            Without a scorer, outputs are recorded and not scored.
          </p>
        )}
      </div>
    </>
  );
}

function ScorerRow({
  scorer,
  modelOptions,
  onChange,
  onRemove,
}: {
  scorer: ScorerConfig;
  modelOptions: ModelOption[];
  onChange: (patch: Partial<ScorerConfig>) => void;
  onRemove: () => void;
}) {
  return (
    <div className="space-y-3 rounded-sp-card bg-sp-surface-lo p-3">
      <div className="flex items-center justify-between gap-2">
        <span className="text-sp-13 font-medium text-sp-text">{SCORER_LABEL[scorer.kind]}</span>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Remove scorer"
          title="Remove scorer"
          onClick={onRemove}
        >
          <X className="h-3.5 w-3.5" />
        </Button>
      </div>
      {scorer.kind === 'contains' && (
        <Input
          aria-label="Text to find"
          placeholder="Text to find"
          value={scorer.needle}
          onChange={(event) => onChange({ needle: event.target.value })}
        />
      )}
      {scorer.kind === 'regex' && (
        <Input
          aria-label="Regular expression"
          placeholder="Pattern"
          className="font-mono text-sp-13"
          value={scorer.pattern}
          onChange={(event) => onChange({ pattern: event.target.value })}
        />
      )}
      {scorer.kind === 'exact-match' && (
        <Select
          value={scorer.expectedFrom}
          onValueChange={(expectedFrom) =>
            onChange({ expectedFrom: expectedFrom as 'expected' | 'reference' })
          }
        >
          <SelectTrigger aria-label="Compare output with">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="expected">The case's expected value</SelectItem>
            <SelectItem value="reference">The case's reference</SelectItem>
          </SelectContent>
        </Select>
      )}
      {scorer.kind === 'json-schema' && (
        <Textarea
          aria-label="JSON schema"
          className="font-mono text-sp-13"
          rows={3}
          value={scorer.schema}
          onChange={(event) => onChange({ schema: event.target.value })}
        />
      )}
      {scorer.kind === 'latency' && (
        <DraftNumberInput
          aria-label="Maximum latency (ms)"
          className="w-32"
          value={scorer.maxMs}
          toSaved={(ms) => ms}
          onValueChange={(maxMs) => onChange({ maxMs })}
        />
      )}
      {scorer.kind === 'cost' && (
        <DraftNumberInput
          aria-label="Maximum cost (USD)"
          className="w-32"
          step={0.001}
          min={0}
          value={scorer.maxUSD}
          toSaved={(usd) => usd}
          onValueChange={(maxUSD) => onChange({ maxUSD })}
        />
      )}
      {scorer.kind === 'script' && (
        <Textarea
          className="font-mono text-sp-13"
          rows={3}
          aria-label="Scorer script"
          placeholder="rs.test('...', () => rs.expect(rs.response.text()).to.include('...'))"
          value={scorer.code}
          onChange={(event) => onChange({ code: event.target.value })}
        />
      )}
      {scorer.kind === 'judge' && (
        <JudgeScorerEditor scorer={scorer} modelOptions={modelOptions} onChange={onChange} />
      )}
      {scorer.kind === 'tool-call' && (
        <div className="space-y-3">
          <div className="space-y-1.5">
            <FieldLabel htmlFor={`tool-name-${scorer.id}`}>
              Expected tool name (optional)
            </FieldLabel>
            <Input
              id={`tool-name-${scorer.id}`}
              placeholder="Any tool"
              value={scorer.expectedTool ?? ''}
              onChange={(event) => onChange({ expectedTool: event.target.value })}
            />
          </div>
          <div className="space-y-1.5">
            <FieldLabel htmlFor={`tool-args-${scorer.id}`}>
              Tool arguments JSON schema (optional)
            </FieldLabel>
            <Textarea
              id={`tool-args-${scorer.id}`}
              className="font-mono text-sp-13"
              rows={3}
              placeholder='{"type":"object","required":["url"]}'
              value={scorer.argsSchema ?? ''}
              onChange={(event) => onChange({ argsSchema: event.target.value })}
            />
          </div>
          <div className="space-y-1.5">
            <FieldLabel htmlFor={`tool-match-${scorer.id}`}>Arguments must equal</FieldLabel>
            <Select
              value={scorer.expectedArgsFrom ?? 'none'}
              onValueChange={(value) =>
                onChange({
                  expectedArgsFrom:
                    value === 'none' ? undefined : (value as 'expected' | 'reference'),
                })
              }
            >
              <SelectTrigger id={`tool-match-${scorer.id}`}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="none">Anything</SelectItem>
                <SelectItem value="expected">The case&apos;s expected value (JSON)</SelectItem>
                <SelectItem value="reference">The case&apos;s reference (JSON)</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>
      )}
      {scorer.kind === 'pairwise' && (
        <div className="space-y-3">
          <JudgeModelSelect
            id={`pairwise-judge-model-${scorer.id}`}
            value={scorer.judgeModel}
            modelOptions={modelOptions}
            onChange={(judgeModel) => onChange({ judgeModel })}
          />
          <div className="flex items-center gap-1">
            <label
              htmlFor={`eval-scorer-swap-positions-${scorer.id}`}
              className="flex items-center gap-2 text-sp-12 text-sp-text"
            >
              <Checkbox
                id={`eval-scorer-swap-positions-${scorer.id}`}
                checked={scorer.swapPositions ?? false}
                onCheckedChange={(value) => onChange({ swapPositions: value === true })}
              />
              Judge in both orders
            </label>
            <HelpTip label="Judge in both orders">
              Judges tend to favour the first answer they read. This asks twice, with the order
              swapped, and doubles the judge calls.
            </HelpTip>
          </div>
        </div>
      )}
    </div>
  );
}

function JudgeModelSelect({
  id,
  value,
  modelOptions,
  onChange,
}: {
  id: string;
  value: ModelRef;
  modelOptions: ModelOption[];
  onChange: (judgeModel: ModelRef) => void;
}) {
  return (
    <div className="space-y-1.5">
      <FieldLabel htmlFor={id}>Judge model</FieldLabel>
      <Select value={modelKey(value)} onValueChange={(model) => onChange(parseModelKey(model))}>
        <SelectTrigger id={id}>
          <SelectValue placeholder="Select a model" />
        </SelectTrigger>
        <SelectContent>
          {modelOptions.map((model) => (
            <SelectItem key={model.key} value={model.key}>
              {model.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

function JudgeScorerEditor({
  scorer,
  modelOptions,
  onChange,
}: {
  scorer: Extract<ScorerConfig, { kind: 'judge' }>;
  modelOptions: ModelOption[];
  onChange: (patch: Partial<ScorerConfig>) => void;
}) {
  const criteria = scorer.criteria ?? [];
  const setCriterion = (index: number, patch: Partial<(typeof criteria)[number]>) =>
    onChange({
      criteria: criteria.map((criterion, current) =>
        current === index ? { ...criterion, ...patch } : criterion
      ),
    });
  const addCriterion = () =>
    onChange({
      criteria: [...criteria, { name: `criterion ${criteria.length + 1}`, rubric: '', weight: 1 }],
    });
  const removeCriterion = (index: number) =>
    onChange({ criteria: criteria.filter((_, current) => current !== index) });

  return (
    <div className="space-y-4">
      <JudgeModelSelect
        id={`judge-model-${scorer.id}`}
        value={scorer.judgeModel}
        modelOptions={modelOptions}
        onChange={(judgeModel) => onChange({ judgeModel })}
      />
      <div className="space-y-2">
        <FieldLabel help="Weight is how much a criterion counts toward the score. A criterion that must pass fails the result on its own.">
          Criteria
        </FieldLabel>
        <div className="space-y-4">
          {criteria.map((criterion, index) => (
            <div key={index} className="space-y-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <Input
                  className="min-w-32 flex-1"
                  aria-label="Criterion name"
                  placeholder="Name"
                  value={criterion.name}
                  onChange={(event) => setCriterion(index, { name: event.target.value })}
                />
                <label
                  htmlFor={`eval-criterion-weight-${scorer.id}-${index}`}
                  className="flex shrink-0 items-center gap-1.5 text-sp-12 text-sp-text"
                >
                  Weight
                  <DraftNumberInput
                    id={`eval-criterion-weight-${scorer.id}-${index}`}
                    className="w-16"
                    step={0.5}
                    min={0}
                    aria-label="Criterion weight"
                    value={criterion.weight ?? 1}
                    toSaved={(weight) => (weight > 0 ? weight : undefined)}
                    onValueChange={(weight) => setCriterion(index, { weight })}
                  />
                </label>
                <label
                  htmlFor={`eval-criterion-gate-${scorer.id}-${index}`}
                  className="flex shrink-0 items-center gap-1.5 text-sp-12 text-sp-text"
                >
                  <Checkbox
                    id={`eval-criterion-gate-${scorer.id}-${index}`}
                    checked={!!criterion.gate}
                    onCheckedChange={(value) => setCriterion(index, { gate: value === true })}
                  />
                  Must pass
                </label>
                {criteria.length > 1 && (
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label="Remove criterion"
                    title="Remove criterion"
                    onClick={() => removeCriterion(index)}
                  >
                    <X className="h-3.5 w-3.5" />
                  </Button>
                )}
              </div>
              <Textarea
                rows={2}
                aria-label="Criterion rubric"
                placeholder="What the judge should check"
                value={criterion.rubric}
                onChange={(event) => setCriterion(index, { rubric: event.target.value })}
              />
            </div>
          ))}
        </div>
        <Button variant="ghost" size="sm" onClick={addCriterion}>
          <Plus className="h-3.5 w-3.5" /> Add criterion
        </Button>
      </div>
      <JudgeAnchorsEditor anchors={scorer.anchors} onChange={(anchors) => onChange({ anchors })} />
      <div className="flex flex-wrap gap-x-6 gap-y-4">
        <div className="space-y-1.5">
          <FieldLabel
            htmlFor={`eval-judge-pass-threshold-${scorer.id}`}
            help="A criterion passes when the judge gives it at least this score."
          >
            Pass score (0 to 1)
          </FieldLabel>
          <DraftNumberInput
            id={`eval-judge-pass-threshold-${scorer.id}`}
            className="w-20"
            step={0.05}
            min={0}
            max={1}
            value={scorer.passThreshold}
            toSaved={(threshold) => Math.max(0, Math.min(1, threshold))}
            onValueChange={(passThreshold) => onChange({ passThreshold })}
          />
        </div>
        <div className="space-y-1.5">
          <FieldLabel
            htmlFor={`eval-judge-samples-${scorer.id}`}
            help="Asks the judge this many times and takes the median score, to smooth out noisy grades. Each time is another model call."
          >
            Judge runs per result
          </FieldLabel>
          <DraftNumberInput
            id={`eval-judge-samples-${scorer.id}`}
            className="w-20"
            min={1}
            max={5}
            value={scorer.samples ?? 1}
            toSaved={(count) => Math.max(1, Math.min(5, Math.floor(count)))}
            onValueChange={(count) => onChange({ samples: count })}
          />
        </div>
      </div>
    </div>
  );
}
