import { AlertTriangle, FilePlus2, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Stepper } from '@/components/ui/spatial';
import { Textarea } from '@/components/ui/textarea';
import type { EvalDraft, EvalTargetMode } from '../store/useAiLabUiStore';
import type { Dataset, EvalConfig } from '../types';
import { FieldLabel } from './FieldLabel';
import { ModelChecklist, type ModelChecklistEntry } from './ModelChecklist';
import { SendUnredactedField } from './SendUnredactedField';

export const CONCURRENCY_HELP =
  'How many model calls run at once. Lower it if a provider limits your rate.';

interface EvalDraftEditorProps {
  draft: EvalDraft;
  savedConfig: EvalConfig | undefined;
  savedConfigs: EvalConfig[];
  evalConfigs: Record<string, EvalConfig>;
  datasets: Record<string, Dataset>;
  checklistEntries: ModelChecklistEntry[];
  selectedSet: Set<string>;
  onPatchDraft: (patch: Partial<EvalDraft>) => void;
  onLoadConfig: (config: EvalConfig) => void;
  onNew: () => void;
  onDelete: () => void;
  onToggleModel: (key: string) => void;
  onChangeSelectedModels: (selected: Set<string>) => void;
  onOpenModels: () => void;
}

/**
 * Whole-percent input that tolerates an empty or partial value while typing
 * (clearing the field to type a new number must not snap back) and clamps to
 * 1-100 on blur. Only valid in-range values reach the draft while typing.
 */
export function PassThresholdInput({
  value,
  onChange,
}: {
  value: number;
  onChange: (pct: number) => void;
}) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  return (
    <Input
      id="eval-pass-threshold"
      data-testid="eval-pass-threshold"
      className="w-20"
      type="number"
      min={1}
      max={100}
      value={text}
      onChange={(event) => {
        setText(event.target.value);
        const n = Math.round(Number(event.target.value));
        if (event.target.value !== '' && Number.isFinite(n) && n >= 1 && n <= 100) onChange(n);
      }}
      onBlur={() => {
        const n = Math.round(Number(text));
        if (text === '' || !Number.isFinite(n)) {
          setText(String(value));
          return;
        }
        const clamped = Math.max(1, Math.min(100, n));
        setText(String(clamped));
        onChange(clamped);
      }}
    />
  );
}

/**
 * The durable eval-config draft form. Its state remains in useAiLabUiStore so
 * a tab switch cannot discard composition that is not yet saved as an eval.
 */
export function EvalDraftEditor({
  draft,
  savedConfig,
  savedConfigs,
  evalConfigs,
  datasets,
  checklistEntries,
  selectedSet,
  onPatchDraft,
  onLoadConfig,
  onNew,
  onDelete,
  onToggleModel,
  onChangeSelectedModels,
  onOpenModels,
}: EvalDraftEditorProps) {
  return (
    <div className="space-y-4">
      {savedConfigs.length > 0 && (
        <div className="space-y-1.5">
          <FieldLabel htmlFor="eval-saved">Saved evals</FieldLabel>
          <div className="flex items-center gap-1.5">
            <Select
              value={savedConfig ? draft.configId : ''}
              onValueChange={(id) => {
                const config = evalConfigs[id];
                if (config) onLoadConfig(config);
              }}
            >
              <SelectTrigger id="eval-saved" className="flex-1">
                <SelectValue placeholder="Select a saved eval" />
              </SelectTrigger>
              <SelectContent>
                {savedConfigs.map((config) => (
                  <SelectItem key={config.id} value={config.id}>
                    {config.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="New eval"
              title="New eval"
              onClick={onNew}
            >
              <FilePlus2 className="h-3.5 w-3.5" />
            </Button>
            {savedConfig && (
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="Delete saved eval"
                title="Delete saved eval"
                onClick={onDelete}
              >
                <Trash2 className="h-3.5 w-3.5 text-destructive" />
              </Button>
            )}
          </div>
        </div>
      )}
      <div className="space-y-1.5">
        <FieldLabel htmlFor="eval-name">Eval name</FieldLabel>
        <Input
          id="eval-name"
          value={draft.name}
          onChange={(event) => onPatchDraft({ name: event.target.value })}
        />
      </div>
      <div className="space-y-1.5">
        <FieldLabel htmlFor="eval-system">System prompt</FieldLabel>
        <Textarea
          id="eval-system"
          value={draft.system}
          onChange={(event) => onPatchDraft({ system: event.target.value })}
          rows={2}
        />
      </div>
      <div className="space-y-1.5">
        <FieldLabel
          htmlFor="eval-user"
          help={'Write {{name}} to insert a variable from each case of the dataset.'}
        >
          User prompt
        </FieldLabel>
        <Textarea
          id="eval-user"
          value={draft.user}
          onChange={(event) => onPatchDraft({ user: event.target.value })}
          rows={3}
        />
      </div>
      <div className="space-y-1.5">
        <FieldLabel htmlFor="eval-dataset">Dataset</FieldLabel>
        <Select value={draft.datasetId} onValueChange={(datasetId) => onPatchDraft({ datasetId })}>
          <SelectTrigger id="eval-dataset">
            <SelectValue placeholder="Select a dataset" />
          </SelectTrigger>
          <SelectContent>
            {Object.values(datasets).map((dataset) => (
              <SelectItem key={dataset.id} value={dataset.id}>
                {dataset.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div className="space-y-1.5">
        <FieldLabel>Models</FieldLabel>
        <ModelChecklist
          models={checklistEntries}
          selected={selectedSet}
          onToggle={onToggleModel}
          onChangeSelected={onChangeSelectedModels}
          onOpenModels={onOpenModels}
        />
      </div>
      <div className="flex flex-wrap gap-x-6 gap-y-4">
        <div className="space-y-1.5">
          <FieldLabel help={CONCURRENCY_HELP}>Concurrency</FieldLabel>
          <Stepper
            value={draft.concurrency}
            onChange={(concurrency) => onPatchDraft({ concurrency })}
            min={1}
            max={16}
            className="h-9"
            ariaLabel="Concurrency"
          />
        </div>
        <div className="space-y-1.5">
          <FieldLabel
            htmlFor="eval-pass-threshold"
            help="How many of the scored results must pass for the run to pass."
          >
            Pass threshold (%)
          </FieldLabel>
          <PassThresholdInput
            value={draft.passThresholdPct}
            onChange={(passThresholdPct) => onPatchDraft({ passThresholdPct })}
          />
        </div>
      </div>
      <div className="space-y-1.5">
        <FieldLabel htmlFor="eval-score-target">Score target</FieldLabel>
        <Select
          value={draft.targetMode}
          onValueChange={(targetMode) => onPatchDraft({ targetMode: targetMode as EvalTargetMode })}
        >
          <SelectTrigger id="eval-score-target">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="text">Model output</SelectItem>
            <SelectItem value="http">Execute as HTTP request</SelectItem>
            <SelectItem value="graphql">Execute as GraphQL request</SelectItem>
          </SelectContent>
        </Select>
        {draft.targetMode !== 'text' && <HttpExecutionWarning />}
      </div>
      <SendUnredactedField
        id="eval-send-unredacted"
        checked={draft.sendUnredactedToCloud === true}
        onChange={(sendUnredactedToCloud) => onPatchDraft({ sendUnredactedToCloud })}
        scope="This choice is saved with the eval."
      />
    </div>
  );
}

function HttpExecutionWarning() {
  return (
    <div
      role="alert"
      className="flex items-start gap-2 rounded-sp-btn bg-warning/10 px-3 py-2 text-sp-12 text-sp-text"
    >
      <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-warning" aria-hidden />
      <p>
        Restura sends every request the model writes to the live endpoint and scores the response.
        The network checks are the same as for your own requests. Only use endpoints you trust.
      </p>
    </div>
  );
}
