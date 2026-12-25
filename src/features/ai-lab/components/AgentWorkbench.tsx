import {
  AGENT_SUITE_SCHEMA_VERSION,
  type AgentBundle,
  AgentBundleSchema,
  AgentSuiteSchema,
  migrateAgentSuite,
  stripImportedAutoApprove,
} from '@shared/agent-lab';
import { Play, Plus, Square, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useConfirmDialog } from '@/components/shared/ConfirmDialog';
import { Button } from '@/components/ui/button';
import { SubTabBar } from '@/components/ui/spatial';
import { Textarea } from '@/components/ui/textarea';
import { useUrlChoice } from '@/hooks/useUrlChoice';
import { downloadBlob } from '@/lib/shared/file-utils';
import { cn } from '@/lib/shared/utils';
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
import {
  BUILDER_STEPS,
  BUILDER_TABS,
  GuidedStep,
  type NormalizedAgentSuite,
  PLACEHOLDER_TASK,
  taskText,
} from './AgentGuidedStep';
import { AgentTelemetrySettings } from './AgentTelemetrySettings';
import { ToolApprovalDialog } from './ApprovalDialog';
import { ShowMore, useShowMore } from './ShowMore';

type NormalizedAgentBundle = AgentBundle & { suite: NormalizedAgentSuite };
type DraftPayload =
  { bundle: false; value: NormalizedAgentSuite } | { bundle: true; value: NormalizedAgentBundle };
/** Imported auto-approvals are dropped (as the CLI refuses them); say which. */
function strippedNote(stripped: string[]): string {
  if (stripped.length === 0) return '';
  return `. Automatic approvals other than read were removed from policy ${stripped.join(', ')}. Add them back if you trust this suite.`;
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
    tasks: [{ id: 'case-1', input: [{ type: 'text' as const, text: PLACEHOLDER_TASK }] }],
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
    description: 'Your edits to this agent suite are not saved.',
    confirmText: 'Discard changes',
    variant: 'destructive',
  });
  const mayReplaceDraft = async () => draft === baseline || (await confirmDiscard());
  const [notice, setNotice] = useState<{ text: string; failed: boolean } | null>(null);
  const setMessage = (text: string) => setNotice({ text, failed: false });
  const setFailure = (error: unknown) =>
    setNotice({ text: error instanceof Error ? error.message : String(error), failed: true });
  const [builderStep, setBuilderStep] = useUrlChoice('step', BUILDER_STEPS, 'task');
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
    setNotice(null);
  };
  const createSuite = async () => {
    if (!(await mayReplaceDraft())) return;
    openDraft(null, starterSuite(providers));
    setNotice(null);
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
  const OVERRIDE_CLEARED = 'Sending unredacted was turned off, because the suite id changed.';
  const save = () => {
    try {
      const parsed = parseDraftPayload();
      if (parsed.bundle) {
        openDraft(null, parsed.value);
        setMessage('The bundle is valid. Bundles are not saved here, so export it to keep it.');
      } else {
        const suite = parsed.value;
        const cleared = releaseForeignOverride(suite.id);
        upsert(suite);
        openDraft(suite.id, suite);
        setMessage(cleared ? `Saved. ${OVERRIDE_CLEARED}` : 'Saved');
      }
    } catch (error) {
      setFailure(error);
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
      setFailure(error);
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
        setMessage(`Bundle imported${strippedNote(stripped)}`);
      } else {
        const { suite: parsed, stripped } = stripImportedAutoApprove(
          migrateAgentSuite(AgentSuiteSchema.parse(raw))
        );
        setSuiteUnredacted(parsed.id, false);
        upsert(parsed);
        openDraft(parsed.id, parsed);
        setMessage(`Imported${strippedNote(stripped)}`);
      }
    } catch (error) {
      setFailure(error);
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
      if (!started) setFailure('Another agent run is active. Stop it first.');
      else if (cleared) setMessage(OVERRIDE_CLEARED);
      else setNotice(null);
    } catch (error) {
      setFailure(error);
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
  };
  let guidedSuite: NormalizedAgentSuite | null = null;
  let guidedPayload: DraftPayload | null = null;
  try {
    const parsed = parseDraftPayload();
    guidedSuite = parsed.bundle ? parsed.value.suite : parsed.value;
    guidedPayload = parsed;
  } catch {
    // Keep the raw JSON editable; the builder comes back once it is valid.
  }

  // The starter's sample text is not a task; running it only spends money.
  const needsTask =
    guidedPayload?.bundle === false &&
    guidedPayload.value.tasks.some((task) => taskText(task) === PLACEHOLDER_TASK);

  const suiteList = useShowMore(Object.values(suites), 30);

  return (
    <div className="grid h-full min-h-0 grid-cols-[220px_minmax(0,1fr)] gap-pane">
      <aside className="sp-floater relative min-h-0 overflow-auto rounded-sp-panel p-2">
        <div className="mb-1 flex items-center gap-1 pl-2">
          <h2 className="sp-label mr-auto">Agent suites</h2>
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
          <Button size="sm" variant="ghost" onClick={() => fileRef.current?.click()}>
            Import
          </Button>
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label="New suite"
            title="New suite"
            onClick={() => void createSuite()}
          >
            <Plus aria-hidden />
          </Button>
        </div>
        <div className="space-y-1">
          {suiteList.shown.map((suite) => (
            <button
              key={suite.id}
              type="button"
              aria-current={suite.id === activeId ? 'true' : undefined}
              onClick={() => void select(suite.id)}
              className={cn(
                'block w-full truncate rounded-sp-btn px-2 py-2 text-left text-sp-13 text-sp-text transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sp-accent',
                suite.id === activeId ? 'bg-sp-active' : 'hover:bg-sp-hover'
              )}
            >
              {suite.name}
            </button>
          ))}
          <ShowMore hidden={suiteList.hidden} onClick={suiteList.showMore} />
        </div>
      </aside>
      <section
        aria-label="Agent suite"
        className="sp-floater relative flex min-h-0 min-w-0 flex-col gap-4 overflow-auto rounded-sp-panel p-4 [&>*]:shrink-0"
      >
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="mr-auto min-w-0 truncate text-sp-16 font-semibold">
              {guidedSuite?.name ?? 'Agent suite'}
            </h2>
            {guidedSuite && unredactedSuites?.[guidedSuite.id] === true && (
              <span
                data-testid="agent-unredacted-badge"
                className="rounded-sp-chip bg-warning/15 px-1.5 py-0.5 text-sp-11 text-warning"
                title="Change this under Limits"
              >
                Sending unredacted to cloud providers
              </span>
            )}
            {activeId && (
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label="Delete suite"
                title="Delete suite"
                onClick={() => {
                  remove(activeId);
                  // The deleted suite stays in the editor, now unsaved.
                  setAgentDraft({ activeId: null, text: draft, baseline: '' });
                }}
              >
                <Trash2 className="text-destructive" />
              </Button>
            )}
            <Button size="sm" variant="outline" onClick={exportSuite}>
              Export
            </Button>
            <Button size="sm" variant="outline" onClick={save}>
              Save suite
            </Button>
            {running ? (
              // Stopping denies any queued approval in the run service.
              <Button size="sm" variant="destructive" onClick={() => cancelAgentRun()}>
                <Square aria-hidden />
                Stop
              </Button>
            ) : (
              <Button
                size="sm"
                disabled={needsTask}
                title={needsTask ? 'Write a task first.' : undefined}
                onClick={run}
              >
                <Play aria-hidden />
                Run suite
              </Button>
            )}
          </div>
          {/* Always as tall as its buttons, so a run does not push the form down. */}
          <div
            className="mt-1 flex min-h-7 flex-wrap items-center gap-x-3 gap-y-1 text-sp-12 text-sp-muted"
            role="status"
          >
            {notice && (
              <span
                className={cn(
                  'max-h-20 overflow-auto whitespace-pre-wrap',
                  notice.failed && 'text-destructive'
                )}
              >
                {notice.text}
              </span>
            )}
            {(running || completedReport || runStatus !== 'Ready') && <span>{runStatus}</span>}
            {running && progress > 0 && (
              <span className="tabular-nums">{Math.round(progress * 100)}%</span>
            )}
            {telemetryStatus && <span>{telemetryStatus}</span>}
            {persistenceError && (
              <>
                <span className="text-destructive">{persistenceError}</span>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => void retryAgentReportPersistence()}
                >
                  Retry save
                </Button>
              </>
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
        </div>
        {guidedSuite && guidedPayload ? (
          <div>
            <SubTabBar
              tabs={BUILDER_TABS}
              value={builderStep}
              onChange={setBuilderStep}
              className="px-0"
            />
            <div className="pt-4">
              <GuidedStep
                step={builderStep}
                suite={guidedSuite}
                sendUnredacted={unredactedSuites?.[guidedSuite.id] === true}
                canSetUnredacted={
                  activeId !== null && activeId === guidedSuite.id && !!suites[activeId]
                }
                onSendUnredactedChange={(enabled) => setSuiteUnredacted(guidedSuite.id, enabled)}
                onChange={(update) => updateGuidedSuite(guidedPayload, update)}
              />
            </div>
          </div>
        ) : (
          <p className="text-sp-12 text-destructive">
            The suite JSON is not valid. Fix it below to use the form again.
          </p>
        )}
        <details>
          <summary className="sp-label cursor-pointer">Suite JSON</summary>
          <Textarea
            aria-label="Agent suite JSON"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            spellCheck={false}
            className="mt-2 min-h-[18rem] resize-y font-mono text-sp-12"
          />
        </details>
        <AgentTelemetrySettings />
        {pendingApproval && (
          <ToolApprovalDialog request={pendingApproval} onResolve={resolveAgentApproval} />
        )}
        <DiscardChangesDialog />
      </section>
    </div>
  );
}
