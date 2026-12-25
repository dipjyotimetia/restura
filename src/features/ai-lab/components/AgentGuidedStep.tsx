import type { migrateAgentSuite } from '@shared/agent-lab';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { buildModelOptions, modelKey } from '../lib/modelOptions';
import { useAiLabStore } from '../store/useAiLabStore';
import { EffortSelect } from './GenerationOptions';

export type NormalizedAgentSuite = ReturnType<typeof migrateAgentSuite>;
type AgentTask = NormalizedAgentSuite['tasks'][number];
type AgentModel = NormalizedAgentSuite['agents'][number]['model'];
export type BuilderStep = 'task' | 'model' | 'tools' | 'checks' | 'review';

export const BUILDER_STEPS: Array<{ id: BuilderStep; label: string }> = [
  { id: 'task', label: 'Task' },
  { id: 'model', label: 'Model' },
  { id: 'tools', label: 'Tools & grounding' },
  { id: 'checks', label: 'Checks & budgets' },
  { id: 'review', label: 'Review & export' },
];

/** What a new suite asks until its author writes a task. */
export const PLACEHOLDER_TASK = 'Describe the task.';

/** The text of a task that is one text, or undefined for one with images or several parts. */
export function taskText(task: AgentTask): string | undefined {
  const [part, ...rest] = task.input;
  return part?.type === 'text' && rest.length === 0 ? part.text : undefined;
}

const withTaskText = (task: AgentTask, text: string): AgentTask => ({
  ...task,
  input: [{ type: 'text', text }],
});

function AgentModelSelect({
  model,
  onChange,
}: {
  model: AgentModel;
  onChange: (model: AgentModel) => void;
}) {
  const providers = useAiLabStore((state) => state.providers);
  const options = buildModelOptions(providers);
  const key = modelKey({ providerConfigId: model.providerId, model: model.model });
  const known = options.some((option) => option.key === key);
  return (
    <div className="space-y-1">
      <Label htmlFor="agent-model" className="text-sp-11 text-sp-muted">
        Model
      </Label>
      <Select
        value={known ? key : ''}
        onValueChange={(next) => {
          const option = options.find((candidate) => candidate.key === next);
          if (option) onChange({ ...model, providerId: option.cfg.id, model: option.model });
        }}
      >
        <SelectTrigger id="agent-model" className="w-80">
          <SelectValue placeholder="Select a model" />
        </SelectTrigger>
        <SelectContent>
          {options.map((option) => (
            <SelectItem key={option.key} value={option.key}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <p className="text-sp-11 text-sp-muted">
        {options.length === 0
          ? 'No models yet. Connect a provider under Models.'
          : known
            ? 'Provider keys stay under Models; a suite never holds them.'
            : `The suite names ${model.model}, which none of your providers has. Pick one to run it here.`}
      </p>
    </div>
  );
}

export function GuidedStep({
  step,
  suite,
  sendUnredacted,
  canSetUnredacted,
  onSendUnredactedChange,
  onChange,
  onExport,
}: {
  step: BuilderStep;
  suite: NormalizedAgentSuite;
  sendUnredacted: boolean;
  /** Only a saved suite can carry the override; an unsaved one has no local identity yet. */
  canSetUnredacted: boolean;
  onSendUnredactedChange: (enabled: boolean) => void;
  onChange: (update: (suite: NormalizedAgentSuite) => NormalizedAgentSuite) => void;
  onExport: () => void;
}) {
  // `GuidedStep` receives a suite validated by AgentSuiteSchema, which requires one agent.
  const agent = suite.agents[0]!;
  const task = suite.tasks[0];
  const text = task && taskText(task);
  if (step === 'task') {
    return (
      <div className="mt-3 grid gap-3 md:grid-cols-2">
        {text !== undefined && (
          <label className="text-sp-11 text-sp-muted md:col-span-2">
            Task
            <Textarea
              aria-label="Task"
              placeholder="What the agent should do, for example: find the cheapest order over $50."
              value={text === PLACEHOLDER_TASK ? '' : text}
              onChange={(event) => {
                const next = event.target.value || PLACEHOLDER_TASK;
                onChange((current) => ({
                  ...current,
                  tasks: current.tasks.map((candidate, index) =>
                    index === 0 ? withTaskText(candidate, next) : candidate
                  ),
                }));
              }}
              className="mt-1 min-h-16 text-xs text-sp-text md:text-xs"
            />
            {suite.tasks.length > 1 && (
              <span className="mt-1 block">
                The first of {suite.tasks.length} tasks. Edit the others in Advanced JSON below.
              </span>
            )}
          </label>
        )}
        <label className="text-sp-11 text-sp-muted">
          Suite name
          <Input
            aria-label="Suite name"
            value={suite.name}
            onChange={(event) => onChange((current) => ({ ...current, name: event.target.value }))}
            className="mt-1 h-8 text-xs text-sp-text"
          />
        </label>
        <label className="text-sp-11 text-sp-muted">
          Agent instructions
          <Textarea
            aria-label="Agent instructions"
            value={agent.instructions}
            onChange={(event) =>
              onChange((current) => ({
                ...current,
                agents: current.agents.map((candidate, index) =>
                  index === 0 ? { ...candidate, instructions: event.target.value } : candidate
                ),
              }))
            }
            className="mt-1 min-h-16 text-xs text-sp-text md:text-xs"
          />
        </label>
      </div>
    );
  }
  if (step === 'model') {
    return (
      <div className="mt-3 space-y-3">
        <AgentModelSelect
          model={agent.model}
          onChange={(model) =>
            onChange((current) => ({
              ...current,
              agents: current.agents.map((candidate, index) =>
                index === 0 ? { ...candidate, model } : candidate
              ),
            }))
          }
        />
        <EffortSelect
          id="agent-effort"
          effort={agent.effort ?? ''}
          onChange={(effort) =>
            onChange((current) => ({
              ...current,
              agents: current.agents.map((candidate, index) => {
                if (index !== 0) return candidate;
                const { effort: _previous, ...rest } = candidate;
                return effort ? { ...rest, effort } : rest;
              }),
            }))
          }
        />
      </div>
    );
  }
  if (step === 'tools') {
    return (
      <p className="mt-3 text-sp-11 text-sp-muted">
        This suite gives its agent{' '}
        {agent.tools.length === 1 ? '1 tool' : `${agent.tools.length} tools`}. Add saved requests
        and MCP servers as tools under <code>tools</code> in Advanced JSON below. Selected
        grounding, also below, only adds text to the prompt.
      </p>
    );
  }
  if (step === 'checks') {
    return (
      <div className="mt-3 flex items-center justify-between gap-3 text-sp-11 text-sp-muted">
        <div className="space-y-2">
          <span>
            Current limits: {agent.limits.maxSteps} steps · {agent.limits.maxWallTimeMs}ms wall time
            · {suite.graders.length} graders.
          </span>
          <label
            htmlFor="agent-send-unredacted"
            className="flex items-start gap-2 text-sp-11 text-sp-text"
          >
            <Checkbox
              id="agent-send-unredacted"
              data-testid="agent-send-unredacted"
              checked={sendUnredacted}
              disabled={!canSetUnredacted}
              onCheckedChange={(checked) => onSendUnredactedChange(checked === true)}
            />
            <span>
              Send unredacted to cloud providers
              <span className="block text-sp-11 text-sp-muted">
                Off by default: calls are refused if the prompt still contains a secret. Kept on
                this machine only, never in the suite JSON. Providers on this machine or your LAN
                are not checked; a local-kind provider at a public host is.
              </span>
            </span>
          </label>
        </div>
        <Button
          size="sm"
          variant="outline"
          onClick={() =>
            onChange((current) => {
              const id = 'desktop-approval';
              const policies = current.policies ?? [];
              const hasPolicy = policies.some((policy) => policy.id === id);
              return {
                ...current,
                policies: hasPolicy
                  ? policies
                  : [
                      ...policies,
                      {
                        id,
                        name: 'Desktop approval',
                        version: 1,
                        autoApprove: [],
                        ciEligible: false,
                      },
                    ],
                agents: current.agents.map((candidate, index) =>
                  index === 0 ? { ...candidate, policyId: id } : candidate
                ),
              };
            })
          }
        >
          Add approval policy
        </Button>
      </div>
    );
  }
  return (
    <div className="mt-3 flex items-center justify-between gap-3 text-sp-11 text-sp-muted">
      <span>
        Review the generated portable schema before committing it. Sensitive tools remain
        approval-gated outside explicit read-only CI manifests.
      </span>
      <Button size="sm" variant="outline" onClick={onExport}>
        Export portable suite
      </Button>
    </div>
  );
}
