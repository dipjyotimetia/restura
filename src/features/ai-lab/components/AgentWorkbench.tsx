import {
  AGENT_SUITE_SCHEMA_VERSION,
  type AgentBundle,
  AgentBundleSchema,
  type AgentSuite,
  AgentSuiteSchema,
  migrateAgentSuite,
  stripImportedAutoApprove,
} from '@shared/agent-lab';
import { Bot, Download, Play, Plus, Save, Square, Trash2, Upload } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useConfirmDialog } from '@/components/shared/ConfirmDialog';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { useMcpStore } from '@/features/mcp/store/useMcpStore';
import { downloadBlob } from '@/lib/shared/file-utils';
import { cn } from '@/lib/shared/utils';
import { useCollectionStore } from '@/store/useCollectionStore';
import {
  cancelAgentRun,
  dismissAgentReport,
  registerAgentRunOwner,
  resolveAgentApproval,
  retryAgentReportPersistence,
  startAgentRun,
  useAgentRunLiveStore,
} from '../run-engine/agentRunService';
import { useAiLabStore } from '../store/useAiLabStore';
import { type AgentDraft, useAiLabUiStore } from '../store/useAiLabUiStore';
import type { AiLabProviderConfig } from '../types';
import { AgentTelemetrySettings } from './AgentTelemetrySettings';
import { ToolApprovalDialog } from './ApprovalDialog';
import { EffortSelect } from './GenerationOptions';

type NormalizedAgentSuite = ReturnType<typeof migrateAgentSuite>;
type NormalizedAgentBundle = AgentBundle & { suite: NormalizedAgentSuite };
type DraftPayload =
  { bundle: false; value: NormalizedAgentSuite } | { bundle: true; value: NormalizedAgentBundle };
type BuilderStep = 'task' | 'model' | 'tools' | 'checks' | 'review';

const BUILDER_STEPS: Array<{ id: BuilderStep; label: string }> = [
  { id: 'task', label: 'Task' },
  { id: 'model', label: 'Model' },
  { id: 'tools', label: 'Tools & grounding' },
  { id: 'checks', label: 'Checks & budgets' },
  { id: 'review', label: 'Review & export' },
];

/** Imported auto-approvals are dropped (as the CLI refuses them); say which. */
function strippedNote(stripped: string[]): string {
  if (stripped.length === 0) return '';
  return `. Auto-approvals beyond read were removed from policy ${stripped.join(', ')}; re-add them here if you trust this suite.`;
}

function starterSuite(providers: Record<string, AiLabProviderConfig> = {}) {
  const id = crypto.randomUUID();
  const provider = Object.values(providers)[0];
  return {
    schemaVersion: AGENT_SUITE_SCHEMA_VERSION,
    id,
    name: 'New agent suite',
    mode: 'regression' as const,
    agents: [
      {
        id: 'agent',
        model: {
          providerId: provider?.id ?? 'provider-config-id',
          model: provider?.models[0] ?? 'model-id',
        },
        instructions: 'Complete the task. Use tools when they improve correctness.',
        tools: [],
        limits: { maxSteps: 12, maxWallTimeMs: 120_000, maxToolCalls: 24 },
      },
    ],
    tasks: [{ id: 'case-1', input: [{ type: 'text' as const, text: 'Describe the task.' }] }],
    graders: [],
    trials: 3,
    grounding: { sourceIds: [], maxBytes: 16_384 },
  };
}

function cleanDraft(activeId: string | null, value: unknown): AgentDraft {
  const text = JSON.stringify(value, null, 2);
  return { activeId, text, baseline: text };
}

export function AgentWorkbench() {
  const suites = useAiLabStore((state) => state.agentSuites);
  const upsert = useAiLabStore((state) => state.upsertAgentSuite);
  const remove = useAiLabStore((state) => state.removeAgentSuite);
  const unredactedSuites = useAiLabStore((state) => state.agentUnredactedSuites);
  const setSuiteUnredacted = useAiLabStore((state) => state.setAgentSuiteUnredacted);
  const providers = useAiLabStore((state) => state.providers);
  const collections = useCollectionStore((state) => state.collections);
  const mcpConnections = useMcpStore((state) => state.connections);
  const openReport = useAiLabUiStore((state) => state.openReport);
  // Session store, not component state: switching sub-tabs unmounts this view.
  const storedDraft = useAiLabUiStore((state) => state.agentDraft);
  const setAgentDraft = useAiLabUiStore((state) => state.setAgentDraft);
  const [firstDraft] = useState(() => {
    const id = Object.keys(suites)[0] ?? null;
    return cleanDraft(id, id ? suites[id] : starterSuite(providers));
  });
  const { activeId, text: draft, baseline } = storedDraft ?? firstDraft;
  /** Show a suite or bundle that has no unsaved edits. */
  const openDraft = (id: string | null, value: unknown) => setAgentDraft(cleanDraft(id, value));
  const setDraft = (text: string) => setAgentDraft({ activeId, text, baseline });
  const { confirm: confirmDiscard, DialogComponent: DiscardChangesDialog } = useConfirmDialog({
    title: 'Discard unsaved changes?',
    description: 'This agent suite has unsaved edits. Opening another one discards them.',
    confirmText: 'Discard',
    variant: 'destructive',
  });
  const mayReplaceDraft = async () => draft === baseline || (await confirmDiscard());
  const [message, setMessage] = useState(
    'Schema v3 · selected grounding is sanitized before it reaches a model'
  );
  const [builderStep, setBuilderStep] = useState<BuilderStep>('task');
  const running = useAgentRunLiveStore((state) => state.running);
  const progress = useAgentRunLiveStore((state) => state.progress);
  const runStatus = useAgentRunLiveStore((state) => state.status);
  const completedReport = useAgentRunLiveStore((state) => state.completedReport);
  const persistenceError = useAgentRunLiveStore((state) => state.persistenceError);
  const navigationReportId = useAgentRunLiveStore((state) => state.navigationReportId);
  const telemetryStatus = useAgentRunLiveStore((state) => state.telemetryStatus);
  // Module-level queue: a pending approval survives a tab switch with the run.
  const pendingApproval = useAgentRunLiveStore((state) => state.pendingApproval);
  const fileRef = useRef<HTMLInputElement>(null);
  const seenNavigationReportId = useRef(navigationReportId);

  useEffect(() => {
    if (navigationReportId && navigationReportId !== seenNavigationReportId.current) {
      seenNavigationReportId.current = navigationReportId;
      openReport(navigationReportId);
    }
  }, [navigationReportId, openReport]);

  useEffect(() => registerAgentRunOwner(), []);

  const select = async (id: string) => {
    if (id === activeId || !(await mayReplaceDraft())) return;
    openDraft(id, suites[id]);
    setMessage('Suite loaded');
  };
  const createSuite = async () => {
    if (await mayReplaceDraft()) openDraft(null, starterSuite(providers));
  };
  const parseDraftPayload = (): DraftPayload => {
    const raw = JSON.parse(draft);
    const bundle = AgentBundleSchema.safeParse(raw);
    if (!bundle.success)
      return { bundle: false, value: migrateAgentSuite(AgentSuiteSchema.parse(raw)) };
    return {
      bundle: true,
      value: { ...bundle.data, suite: migrateAgentSuite(bundle.data.suite) },
    };
  };
  // The override belongs to the saved suite the user opened. If JSON lands on a
  // different id (a pasted or edited id), the override is not inherited.
  const releaseForeignOverride = (id: string): boolean => {
    if (id === activeId || unredactedSuites?.[id] !== true) return false;
    setSuiteUnredacted(id, false);
    return true;
  };
  const OVERRIDE_CLEARED = 'The unredacted-cloud override was turned off for this suite id.';
  const save = () => {
    try {
      const parsed = parseDraftPayload();
      if (parsed.bundle) {
        openDraft(null, parsed.value);
        setMessage('Bundle schema-validated; export it to commit with your project');
      } else {
        const suite = parsed.value;
        const cleared = releaseForeignOverride(suite.id);
        upsert(suite);
        openDraft(suite.id, suite);
        setMessage(cleared ? `Saved. ${OVERRIDE_CLEARED}` : 'Saved and schema-validated');
      }
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    }
  };
  const exportSuite = () => {
    try {
      const parsed = parseDraftPayload();
      const url = URL.createObjectURL(
        new Blob([JSON.stringify(parsed.value, null, 2)], { type: 'application/json' })
      );
      const link = document.createElement('a');
      link.href = url;
      link.download = `${parsed.value.id}.${parsed.bundle ? 'agent-bundle' : 'agent-suite'}.json`;
      link.click();
      URL.revokeObjectURL(url);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    }
  };
  const importSuite = async (file: File) => {
    try {
      const raw = JSON.parse(await file.text());
      const bundle = AgentBundleSchema.safeParse(raw);
      if (bundle.success) {
        // A file's auto-approvals are never trusted; the user re-grants them here.
        const { suite, stripped } = stripImportedAutoApprove(migrateAgentSuite(bundle.data.suite));
        const parsed = { ...bundle.data, suite };
        setSuiteUnredacted(parsed.suite.id, false);
        openDraft(null, parsed);
        setMessage(`Bundle imported and schema-validated${strippedNote(stripped)}`);
      } else {
        const { suite: parsed, stripped } = stripImportedAutoApprove(
          migrateAgentSuite(AgentSuiteSchema.parse(raw))
        );
        setSuiteUnredacted(parsed.id, false);
        upsert(parsed);
        openDraft(parsed.id, parsed);
        setMessage(`Imported and schema-validated${strippedNote(stripped)}`);
      }
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    }
  };
  const run = () => {
    try {
      const parsed = parseDraftPayload();
      const cleared = releaseForeignOverride(
        parsed.bundle ? parsed.value.suite.id : parsed.value.id
      );
      if (!parsed.bundle) {
        upsert(parsed.value);
        setAgentDraft({ activeId: parsed.value.id, text: draft, baseline: draft });
      }
      const started = startAgentRun(parsed.value, providers);
      if (!started)
        setMessage('An agent run is already active. Cancel it before starting another.');
      else if (cleared) setMessage(`Running. ${OVERRIDE_CLEARED}`);
      else if (parsed.bundle) setMessage('Running deterministic fixture bundle');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    }
  };
  const toggleGrounding = (sourceId: string) => {
    try {
      const parsed = parseDraftPayload();
      const suite = parsed.bundle ? parsed.value.suite : parsed.value;
      const grounding = suite.grounding;
      const selected = new Set(grounding.sourceIds);
      if (selected.has(sourceId)) selected.delete(sourceId);
      else selected.add(sourceId);
      const nextSuite = { ...suite, grounding: { ...grounding, sourceIds: [...selected] } };
      const next = parsed.bundle ? { ...parsed.value, suite: nextSuite } : nextSuite;
      setDraft(JSON.stringify(next, null, 2));
      setMessage(`Grounding ${selected.has(sourceId) ? 'enabled' : 'disabled'} for ${sourceId}`);
    } catch (error) {
      setMessage(
        `Fix suite JSON before selecting grounding: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  };
  const updateGuidedSuite = (
    payload: DraftPayload,
    update: (suite: NormalizedAgentSuite) => NormalizedAgentSuite
  ) => {
    const suite = payload.bundle ? payload.value.suite : payload.value;
    const nextSuite = update(suite);
    setDraft(
      JSON.stringify(payload.bundle ? { ...payload.value, suite: nextSuite } : nextSuite, null, 2)
    );
    setMessage('Builder updated the portable suite');
  };
  let selectedGrounding = new Set<string>();
  let guidedSuite: NormalizedAgentSuite | null = null;
  let guidedPayload: DraftPayload | null = null;
  try {
    const parsed = parseDraftPayload();
    const suite = parsed.bundle ? parsed.value.suite : parsed.value;
    selectedGrounding = new Set(suite.grounding.sourceIds);
    guidedSuite = suite;
    guidedPayload = parsed;
  } catch {
    // Keep the raw JSON editable; source buttons become inactive until valid.
  }

  return (
    <div className="grid h-full min-h-0 grid-cols-[220px_minmax(0,1fr)] gap-pane">
      <aside className="sp-floater relative min-h-0 overflow-auto rounded-sp-panel p-3">
        <div className="mb-3 flex items-center justify-between">
          <div>
            <h2 className="text-sp-12 font-semibold">Agent suites</h2>
            <p className="text-sp-11 text-sp-muted">Portable regression specs</p>
          </div>
          <Button
            size="sm"
            variant="ghost"
            aria-label="New suite"
            onClick={() => void createSuite()}
          >
            <Plus className="h-4 w-4" />
          </Button>
        </div>
        <div className="space-y-1">
          {Object.values(suites).map((suite) => (
            <button
              key={suite.id}
              type="button"
              onClick={() => void select(suite.id)}
              className={cn(
                'w-full rounded-sp-btn px-2 py-2 text-left text-sp-11 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sp-accent',
                suite.id === activeId ? 'bg-sp-active' : 'hover:bg-sp-hover'
              )}
            >
              <span className="block truncate font-medium">{suite.name}</span>
              <span className="text-sp-11 text-sp-muted">
                {suite.tasks.length} tasks · {suite.trials} trials
              </span>
            </button>
          ))}
        </div>
      </aside>
      <section className="sp-floater relative flex min-h-0 min-w-0 flex-col gap-3 overflow-auto rounded-sp-panel p-4">
        <div className="flex flex-wrap items-center gap-2">
          <Bot className="h-4 w-4 text-sp-accent" />
          <div className="mr-auto min-w-0">
            <h2 className="text-sp-14 font-semibold">Agent Workbench</h2>
            <p className="text-sp-11 text-sp-muted">
              Models, MCP/tools, budgets, trials, graders and approvals in one versioned suite.
            </p>
          </div>
          <input
            ref={fileRef}
            aria-label="Import agent suite"
            className="hidden"
            type="file"
            accept="application/json,.json"
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) void mayReplaceDraft().then((ok) => (ok ? importSuite(file) : undefined));
              event.target.value = '';
            }}
          />
          <Button size="sm" variant="outline" onClick={() => fileRef.current?.click()}>
            <Upload className="h-3.5 w-3.5" />
            Import
          </Button>
          <Button size="sm" variant="outline" onClick={exportSuite}>
            <Download className="h-3.5 w-3.5" />
            Export
          </Button>
          {activeId && (
            <Button
              size="sm"
              variant="ghost"
              aria-label="Delete suite"
              onClick={() => {
                remove(activeId);
                // The deleted suite stays in the editor, now unsaved.
                setAgentDraft({ activeId: null, text: draft, baseline: '' });
              }}
            >
              <Trash2 className="h-3.5 w-3.5" />
            </Button>
          )}
          {running ? (
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                // Cancelling denies any queued approval in the run service.
                cancelAgentRun();
              }}
            >
              <Square className="h-3.5 w-3.5" />
              Cancel
            </Button>
          ) : (
            <>
              {guidedSuite && unredactedSuites?.[guidedSuite.id] === true && (
                <span
                  data-testid="agent-unredacted-badge"
                  className="rounded-sp-btn border border-sp-line px-1.5 py-0.5 text-sp-11 text-sp-text"
                  title="Secret check is off for cloud providers on this machine. Change it under Checks & budgets."
                >
                  Sending unredacted to cloud
                </span>
              )}
              <Button size="sm" variant="outline" onClick={run}>
                <Play className="h-3.5 w-3.5" />
                Run
              </Button>
            </>
          )}
          <Button size="sm" onClick={save}>
            <Save className="h-3.5 w-3.5" />
            Save suite
          </Button>
        </div>
        <div className="rounded-sp-card border border-sp-line bg-sp-surface p-3">
          <div className="flex flex-wrap gap-1" role="tablist" aria-label="Guided suite builder">
            {BUILDER_STEPS.map((step) => (
              <button
                key={step.id}
                type="button"
                className="sp-tab h-7 rounded-sp-btn px-2.5 text-sp-12 font-medium text-sp-muted transition-colors hover:text-sp-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sp-accent aria-selected:text-sp-text"
                role="tab"
                aria-selected={builderStep === step.id}
                onClick={() => setBuilderStep(step.id)}
              >
                {step.label}
              </button>
            ))}
          </div>
          {guidedSuite && guidedPayload ? (
            <GuidedStep
              step={builderStep}
              suite={guidedSuite}
              sendUnredacted={unredactedSuites?.[guidedSuite.id] === true}
              canSetUnredacted={
                activeId !== null && activeId === guidedSuite.id && !!suites[activeId]
              }
              onSendUnredactedChange={(enabled) => setSuiteUnredacted(guidedSuite.id, enabled)}
              onChange={(update) => updateGuidedSuite(guidedPayload, update)}
              onExport={exportSuite}
            />
          ) : (
            <p className="mt-3 text-sp-11 text-destructive">
              Fix expert JSON to resume guided editing.
            </p>
          )}
        </div>
        <details className="shrink-0 rounded-sp-card border border-sp-line bg-sp-surface">
          <summary className="cursor-pointer px-3 py-2 text-sp-11 font-medium text-sp-muted">
            Advanced JSON · schema-validated portable suite
          </summary>
          <textarea
            aria-label="Agent suite JSON"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            spellCheck={false}
            className="min-h-[18rem] w-full resize-y rounded-b-sp-card border-t border-sp-line bg-sp-field p-4 font-mono text-sp-11 leading-5 text-sp-text outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sp-accent"
          />
        </details>
        <div className="rounded-sp-card border border-sp-line bg-sp-surface p-3">
          <div className="mb-2 flex items-baseline justify-between gap-3">
            <div>
              <h3 className="text-sp-11 font-semibold">Selected grounding</h3>
              <p className="text-sp-11 text-sp-muted">
                Only these sanitized collection summaries or MCP catalogs are added as model
                evidence.
              </p>
            </div>
            <span className="text-sp-11 text-sp-muted">{selectedGrounding.size} selected</span>
          </div>
          <div className="flex flex-wrap gap-2">
            {collections.map((collection) => (
              <Button
                key={collection.id}
                size="sm"
                variant="outline"
                className={cn(
                  selectedGrounding.has(collection.id) && 'border-sp-accent/50 bg-sp-active'
                )}
                aria-pressed={selectedGrounding.has(collection.id)}
                onClick={() => toggleGrounding(collection.id)}
              >
                Collection · {collection.name}
              </Button>
            ))}
            {Object.values(mcpConnections).map((connection) => (
              <Button
                key={connection.id}
                size="sm"
                variant="outline"
                className={cn(
                  selectedGrounding.has(connection.id) && 'border-sp-accent/50 bg-sp-active'
                )}
                aria-pressed={selectedGrounding.has(connection.id)}
                onClick={() => toggleGrounding(connection.id)}
              >
                MCP · {(connection.capabilities?.serverName ?? connection.url) || connection.id}
              </Button>
            ))}
            {collections.length === 0 && Object.keys(mcpConnections).length === 0 && (
              <span className="text-sp-11 text-sp-muted">
                Create a collection or MCP connection to make it available for grounding.
              </span>
            )}
          </div>
        </div>
        <div className="shrink-0 truncate text-sp-11 text-sp-muted" role="status">
          {running || completedReport || runStatus !== 'Ready' ? runStatus : message}
          {telemetryStatus ? ` · ${telemetryStatus}` : ''}
          {persistenceError ? ` · ${persistenceError}` : ''}
          {running && progress > 0 ? ` · ${Math.round(progress * 100)}%` : ''}
          {persistenceError && (
            <Button size="sm" variant="ghost" onClick={() => void retryAgentReportPersistence()}>
              Retry save
            </Button>
          )}
          {persistenceError && completedReport && (
            <>
              <Button
                size="sm"
                variant="ghost"
                onClick={() =>
                  downloadBlob(
                    JSON.stringify(completedReport, null, 2),
                    `${completedReport.id}.agent-report.json`
                  )
                }
              >
                Export report
              </Button>
              <Button size="sm" variant="ghost" onClick={dismissAgentReport}>
                Dismiss
              </Button>
            </>
          )}
          {completedReport && (
            <Button size="sm" variant="ghost" onClick={() => openReport(completedReport.id)}>
              View report
            </Button>
          )}
        </div>
        <AgentTelemetrySettings />
        {pendingApproval && (
          <ToolApprovalDialog request={pendingApproval} onResolve={resolveAgentApproval} />
        )}
        <DiscardChangesDialog />
      </section>
    </div>
  );
}

function GuidedStep({
  step,
  suite,
  sendUnredacted,
  canSetUnredacted,
  onSendUnredactedChange,
  onChange,
  onExport,
}: {
  step: BuilderStep;
  suite: AgentSuite;
  sendUnredacted: boolean;
  /** Only a saved suite can carry the override; an unsaved one has no local identity yet. */
  canSetUnredacted: boolean;
  onSendUnredactedChange: (enabled: boolean) => void;
  onChange: (update: (suite: NormalizedAgentSuite) => NormalizedAgentSuite) => void;
  onExport: () => void;
}) {
  // `GuidedStep` receives a suite validated by AgentSuiteSchema, which requires one agent.
  const agent = suite.agents[0]!;
  if (step === 'task') {
    return (
      <div className="mt-3 grid gap-3 md:grid-cols-2">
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
        <p className="text-sp-11 text-sp-muted">
          Primary model: {agent.model.providerId}/{agent.model.model}. Configure provider
          credentials in Models; suites never contain inline credentials.
        </p>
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
        Configure saved request and MCP tool sources below, then select only sanitized grounding
        evidence needed for this task.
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
