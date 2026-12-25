import type { migrateAgentSuite } from '@shared/agent-lab';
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
import { useMcpStore } from '@/features/mcp/store/useMcpStore';
import { useCollectionStore } from '@/store/useCollectionStore';
import { buildModelOptions, modelKey } from '../lib/modelOptions';
import { plural } from '../lib/plural';
import { useAiLabStore } from '../store/useAiLabStore';
import { FieldLabel } from './FieldLabel';
import { EffortSelect } from './GenerationOptions';
import { SendUnredactedField } from './SendUnredactedField';
import { ShowMore, useShowMore } from './ShowMore';

export type NormalizedAgentSuite = ReturnType<typeof migrateAgentSuite>;
type AgentTask = NormalizedAgentSuite['tasks'][number];
type AgentModel = NormalizedAgentSuite['agents'][number]['model'];
type SuiteUpdate = (update: (suite: NormalizedAgentSuite) => NormalizedAgentSuite) => void;

export const BUILDER_STEPS = ['task', 'model', 'tools', 'limits'] as const;
export type BuilderStep = (typeof BUILDER_STEPS)[number];
export const BUILDER_TABS: ReadonlyArray<{ value: BuilderStep; label: string }> = [
  { value: 'task', label: 'Task' },
  { value: 'model', label: 'Model' },
  { value: 'tools', label: 'Tools' },
  { value: 'limits', label: 'Limits' },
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
    <div className="space-y-1.5">
      <FieldLabel
        htmlFor="agent-model"
        help="A suite names its model. It never holds your provider keys."
      >
        Model
      </FieldLabel>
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
      {options.length === 0 ? (
        <p className="text-sp-12 text-sp-muted">No models yet. Connect a provider under Models.</p>
      ) : (
        !known && (
          <p className="text-sp-12 text-warning">
            The suite names {model.model}, which none of your providers has. Pick one to run it
            here.
          </p>
        )
      )}
    </div>
  );
}

/** Collections and MCP servers whose request or tool list goes into the prompt. */
function ContextPicker({
  selectedIds,
  onToggle,
}: {
  selectedIds: readonly string[];
  onToggle: (id: string) => void;
}) {
  const collections = useCollectionStore((state) => state.collections);
  const connections = useMcpStore((state) => state.connections);
  const sources = [
    ...collections.map(({ id, name }) => ({ id, name, kind: 'Collection' })),
    ...Object.values(connections).map((connection) => ({
      id: connection.id,
      name: (connection.capabilities?.serverName ?? connection.url) || connection.id,
      kind: 'MCP server',
    })),
  ];
  const { shown, hidden, showMore } = useShowMore(sources, 20);
  return (
    <fieldset className="space-y-1.5">
      <legend className="contents">
        <FieldLabel help="Adds the names, methods and URLs of a collection's requests, or a server's tool list, to the prompt. Headers, bodies and credentials are left out.">
          Context
        </FieldLabel>
      </legend>
      {sources.length === 0 && (
        <p className="text-sp-12 text-sp-muted">
          Create a collection or MCP connection to use it here.
        </p>
      )}
      <div>
        {shown.map(({ id, name, kind }) => (
          <label
            key={id}
            htmlFor={`agent-context-${id}`}
            className="flex w-fit cursor-pointer items-center gap-2 py-1 text-sp-12 text-sp-text"
          >
            <Checkbox
              id={`agent-context-${id}`}
              checked={selectedIds.includes(id)}
              onCheckedChange={() => onToggle(id)}
            />
            <span>{name}</span>
            <span className="text-sp-muted">{kind}</span>
          </label>
        ))}
      </div>
      <ShowMore hidden={hidden} onClick={showMore} />
    </fieldset>
  );
}

export function GuidedStep({
  step,
  suite,
  sendUnredacted,
  canSetUnredacted,
  onSendUnredactedChange,
  onChange,
}: {
  step: BuilderStep;
  suite: NormalizedAgentSuite;
  sendUnredacted: boolean;
  /** Only a saved suite can carry the override; an unsaved one has no local identity yet. */
  canSetUnredacted: boolean;
  onSendUnredactedChange: (enabled: boolean) => void;
  onChange: SuiteUpdate;
}) {
  // `GuidedStep` receives a suite validated by AgentSuiteSchema, which requires one agent.
  const agent = suite.agents[0]!;
  const task = suite.tasks[0];
  const text = task && taskText(task);
  if (step === 'task') {
    return (
      <div className="space-y-4">
        {text !== undefined && (
          <div className="space-y-1.5">
            <FieldLabel htmlFor="agent-task">Task</FieldLabel>
            <Textarea
              id="agent-task"
              placeholder="Find the cheapest order over $50"
              rows={3}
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
            />
            {suite.tasks.length > 1 && (
              <p className="text-sp-12 text-sp-muted">
                This is the first of {suite.tasks.length} tasks. Edit the others in the suite JSON.
              </p>
            )}
          </div>
        )}
        <div className="space-y-1.5">
          <FieldLabel htmlFor="agent-instructions">Agent instructions</FieldLabel>
          <Textarea
            id="agent-instructions"
            rows={3}
            value={agent.instructions}
            onChange={(event) =>
              onChange((current) => ({
                ...current,
                agents: current.agents.map((candidate, index) =>
                  index === 0 ? { ...candidate, instructions: event.target.value } : candidate
                ),
              }))
            }
          />
        </div>
        <div className="space-y-1.5">
          <FieldLabel htmlFor="agent-suite-name">Suite name</FieldLabel>
          <Input
            id="agent-suite-name"
            value={suite.name}
            onChange={(event) => onChange((current) => ({ ...current, name: event.target.value }))}
          />
        </div>
      </div>
    );
  }
  if (step === 'model') {
    return (
      <div className="space-y-4">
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
      <div className="space-y-6">
        <div className="space-y-1.5">
          <FieldLabel help="Tools that only read run on their own. Every other tool asks for your approval, unless the suite's policy approves it.">
            Tools
          </FieldLabel>
          <p className="text-sp-12 text-sp-text">
            The agent has {plural(agent.tools.length, 'tool')}. Add saved requests and MCP servers
            under <code>tools</code> in the suite JSON.
          </p>
        </div>
        <ContextPicker
          selectedIds={suite.grounding.sourceIds}
          onToggle={(id) =>
            onChange((current) => {
              const { sourceIds } = current.grounding;
              return {
                ...current,
                grounding: {
                  ...current.grounding,
                  sourceIds: sourceIds.includes(id)
                    ? sourceIds.filter((candidate) => candidate !== id)
                    : [...sourceIds, id],
                },
              };
            })
          }
        />
      </div>
    );
  }
  return (
    <div className="space-y-6">
      <p className="text-sp-12 text-sp-text">
        Each trial can take {plural(agent.limits.maxSteps, 'step')} and{' '}
        {plural(agent.limits.maxWallTimeMs / 1000, 'second')}. The suite has{' '}
        {plural(suite.graders.length, 'grader')}. Change these in the suite JSON.
      </p>
      <div className="flex items-center gap-1">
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
        <HelpTip label="approval policy">
          Every tool that does more than read asks for your approval, and the suite cannot run in
          CI.
        </HelpTip>
      </div>
      <SendUnredactedField
        id="agent-send-unredacted"
        checked={sendUnredacted}
        disabled={!canSetUnredacted}
        onChange={onSendUnredactedChange}
        scope={`This choice stays on this machine and is never in the suite JSON.${canSetUnredacted ? '' : ' Save the suite before you turn it on.'}`}
      />
    </div>
  );
}
