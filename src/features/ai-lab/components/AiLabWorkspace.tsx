import {
  ArrowLeft,
  BarChart3,
  Bot,
  Database,
  Download,
  FlaskConical,
  Gauge,
  PlaySquare,
  Trophy,
  Workflow,
} from 'lucide-react';
import { useEffect, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { DESKTOP_RELEASES_URL } from '@/components/shared/WebNativeDownloadBanner';
import { Button } from '@/components/ui/button';
import { Floater } from '@/components/ui/spatial';
import { hasCapability } from '@/lib/shared/capabilityHere';
import { isModalOpen } from '@/lib/shared/modal';
import { getPlatform, isElectron } from '@/lib/shared/platform';
import { cn } from '@/lib/shared/utils';
import { useAiLabStore } from '../store/useAiLabStore';
import { type AiLabTab, useAiLabUiStore } from '../store/useAiLabUiStore';
import { useArenaStore } from '../store/useArenaStore';
import { useEvalRunStore } from '../store/useEvalRunStore';
import { AgentWorkbench } from './AgentWorkbench';
import { Arena } from './Arena';
import { DatasetEditor } from './DatasetEditor';
import { EvalBuilder } from './EvalBuilder';
import { FirstRunChecklist } from './FirstRunChecklist';
import { Playground } from './Playground';
import { ProviderManager } from './ProviderManager';
import { ReportView } from './ReportView';

const region = (value: 'drag' | 'no-drag'): React.CSSProperties =>
  ({ WebkitAppRegion: value }) as React.CSSProperties;

const NAV_ITEMS: Array<{
  value: AiLabTab;
  label: string;
  description: string;
  icon: typeof FlaskConical;
}> = [
  { value: 'playground', label: 'Playground', description: 'Compare prompts', icon: PlaySquare },
  { value: 'agents', label: 'Agents', description: 'Build & evaluate loops', icon: Workflow },
  { value: 'datasets', label: 'Datasets', description: 'Manage test cases', icon: Database },
  { value: 'evals', label: 'Evals', description: 'Score model runs', icon: Gauge },
  { value: 'arena', label: 'Arena', description: 'Rank head to head', icon: Trophy },
  { value: 'reports', label: 'Reports', description: 'Inspect results', icon: BarChart3 },
  { value: 'providers', label: 'Models', description: 'Connections & catalog', icon: Bot },
];

const TAB_KEYS: Record<string, AiLabTab> = {
  Digit1: 'playground',
  Digit2: 'agents',
  Digit3: 'datasets',
  Digit4: 'evals',
  Digit5: 'arena',
  Digit6: 'reports',
  Digit7: 'providers',
};

export default function AiLabWorkspace() {
  const navigate = useNavigate();
  const tab = useAiLabUiStore((state) => state.tab);
  const setTab = useAiLabUiStore((state) => state.setTab);
  const providers = useAiLabStore((state) => state.providers);
  const datasetCount = useAiLabStore((state) => Object.keys(state.datasets).length);
  const recentModelCount = useAiLabStore((state) => state.recentModelKeys.length);
  const evalRuns = useEvalRunStore((state) => state.runs);
  const runReports = useAiLabStore((state) => state.runReports);
  const arenaRuns = useArenaStore((state) => state.runs);

  const providerCount = Object.keys(providers).length;
  const modelCount = useMemo(
    () => Object.values(providers).reduce((count, provider) => count + provider.models.length, 0),
    [providers]
  );
  const reportOnlyCount = Object.keys(runReports).filter((id) => !evalRuns[id]).length;
  const runCount = Object.keys(evalRuns).length + Object.keys(arenaRuns).length + reportOnlyCount;
  const current = NAV_ITEMS.find((item) => item.value === tab) ?? NAV_ITEMS[0]!;

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target;
      if (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        (target instanceof HTMLElement && target.isContentEditable)
      )
        return;
      // A tab switch behind an open dialog unmounts the view the dialog edits.
      if (isModalOpen()) return;
      if (event.altKey && !event.metaKey && !event.ctrlKey) {
        // Match on the physical key: macOS Option+digit yields '¡', '™', … in event.key.
        const next = TAB_KEYS[event.code];
        if (next) {
          event.preventDefault();
          setTab(next);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [setTab]);

  const showTrafficLights = isElectron() && getPlatform() === 'darwin';

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden text-sp-text">
      <header
        style={{ ...region('drag'), height: 40 }}
        className="flex shrink-0 select-none items-center gap-3 px-3.5"
      >
        {showTrafficLights && <span className="block w-14 shrink-0" aria-hidden />}
        <Button
          variant="ghost"
          size="sm"
          onClick={() => navigate('/')}
          aria-label="Back to workspace"
          style={region('no-drag')}
        >
          <ArrowLeft className="h-4 w-4" />
        </Button>
        <FlaskConical className="h-4 w-4 text-sp-muted" aria-hidden />
        <h1 className="text-sp-14 font-semibold">AI Lab</h1>
        <span className="hidden text-sp-11 text-sp-muted min-[900px]:inline">
          Prompt and model evaluation workspace
        </span>

        {hasCapability('aiLab.basic') && (
          <div className="ml-auto flex items-center gap-1.5" style={region('no-drag')}>
            <ReadinessButton
              label={
                providerCount
                  ? `${providerCount} ${providerCount === 1 ? 'provider' : 'providers'}`
                  : 'No providers'
              }
              ready={providerCount > 0}
              onClick={() => setTab('providers')}
            />
            <ReadinessButton
              label={
                modelCount ? `${modelCount} ${modelCount === 1 ? 'model' : 'models'}` : 'No models'
              }
              ready={modelCount > 0}
              onClick={() => setTab('providers')}
            />
            <ReadinessButton
              label={runCount ? `${runCount} ${runCount === 1 ? 'run' : 'runs'}` : 'No runs'}
              ready={runCount > 0}
              onClick={() => setTab('reports')}
            />
          </div>
        )}
      </header>

      {!hasCapability('aiLab.basic') ? (
        <DesktopOnly />
      ) : (
        <div className="flex min-h-0 flex-1 gap-pane px-pane pb-pane">
          <nav
            aria-label="AI Lab sections"
            className="sp-floater relative flex w-52 shrink-0 flex-col overflow-y-auto rounded-sp-panel p-2 max-[1000px]:w-14"
          >
            <div className="mb-2 px-2 pt-1 text-sp-11 font-semibold text-sp-dim max-[1000px]:sr-only">
              Workbench
            </div>
            <div className="space-y-1">
              {NAV_ITEMS.map((item, index) => {
                const Icon = item.icon;
                const active = item.value === tab;
                const count =
                  item.value === 'datasets'
                    ? datasetCount
                    : item.value === 'reports'
                      ? runCount
                      : item.value === 'providers'
                        ? modelCount
                        : 0;
                return (
                  <button
                    key={item.value}
                    type="button"
                    aria-label={item.label}
                    aria-current={active ? 'page' : undefined}
                    title={`${item.label} · ${item.description} (Alt+${index + 1})`}
                    onClick={() => setTab(item.value)}
                    className={cn(
                      'flex w-full items-center gap-2.5 rounded-sp-btn px-2.5 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sp-accent/50 max-[1000px]:justify-center max-[1000px]:px-2',
                      active
                        ? 'bg-sp-active text-sp-text'
                        : 'text-sp-muted hover:bg-sp-hover hover:text-sp-text'
                    )}
                  >
                    <Icon className={cn('h-4 w-4 shrink-0', active && 'text-sp-accent')} />
                    <span className="min-w-0 flex-1 max-[1000px]:hidden">
                      <span className="block truncate text-sp-12 font-medium">{item.label}</span>
                      <span className="block truncate text-sp-11 text-sp-dim [@media(max-height:760px)]:hidden">
                        {item.description}
                      </span>
                    </span>
                    {count > 0 && (
                      <span className="rounded-sp-chip bg-sp-surface-lo px-1.5 py-0.5 text-sp-11 tabular-nums text-sp-muted max-[1000px]:hidden">
                        {count}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>

            <div className="max-[1000px]:hidden">
              <FirstRunChecklist
                steps={[
                  { label: 'Add a model', done: modelCount > 0, tab: 'providers' },
                  { label: 'Run a prompt', done: recentModelCount > 0, tab: 'playground' },
                  { label: 'Save a dataset', done: datasetCount > 0, tab: 'datasets' },
                  { label: 'Run an eval', done: runCount > 0, tab: 'evals' },
                ]}
                onOpen={setTab}
              />
            </div>

            <div className="mt-auto border-t border-sp-line px-2 pt-2 max-[1000px]:hidden [@media(max-height:760px)]:hidden">
              <div className="text-sp-11 font-semibold text-sp-dim">Now viewing</div>
              <div className="mt-1 text-sp-11 font-medium text-sp-text">{current.label}</div>
              <div className="text-sp-11 text-sp-muted">{current.description}</div>
            </div>
          </nav>

          <main
            className="min-h-0 min-w-0 flex-1 overflow-hidden"
            aria-label={`${current.label} workspace`}
          >
            <div key={tab} className="h-full animate-sp-panel-in">
              {tab === 'playground' && <Playground />}
              {tab === 'agents' && <AgentWorkbench />}
              {tab === 'datasets' && <DatasetEditor />}
              {tab === 'evals' && <EvalBuilder />}
              {tab === 'arena' && <Arena />}
              {tab === 'reports' && <ReportView />}
              {tab === 'providers' && <ProviderManager />}
            </div>
          </main>
        </div>
      )}
    </div>
  );
}

function ReadinessButton({
  label,
  ready,
  onClick,
}: {
  label: string;
  ready: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex h-control-sm items-center gap-1.5 rounded-sp-btn border border-sp-pane-line bg-sp-pane px-2 text-sp-11 text-sp-muted transition-colors hover:border-sp-line-strong hover:text-sp-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sp-accent"
    >
      <span
        className={cn('h-1.5 w-1.5 rounded-full', ready ? 'bg-success' : 'bg-sp-dim')}
        aria-hidden
      />
      {label}
    </button>
  );
}

function DesktopOnly() {
  return (
    <div className="flex flex-1 items-center justify-center p-8">
      <Floater className="flex max-w-lg flex-col items-center gap-3 p-8 text-center">
        <FlaskConical className="h-8 w-8 text-sp-dim" aria-hidden />
        <h2 className="text-lg font-semibold text-sp-text">AI Lab is a desktop-only feature</h2>
        <p className="max-w-md text-sp-13 text-sp-muted">
          Model calls need provider keys kept in your OS keychain and direct access to local
          runtimes, which a browser tab cannot give. The desktop app adds:
        </p>
        <ul className="max-w-md list-disc space-y-0.5 pl-5 text-left text-sp-13 text-sp-muted">
          <li>a Playground that compares models side by side</li>
          <li>datasets, evals with LLM judges, and an Arena leaderboard</li>
          <li>agent suites that call your saved requests and MCP servers</li>
          <li>local models through Ollama and other OpenAI-compatible runtimes</li>
        </ul>
        <Button asChild size="sm" className="mt-1">
          <a href={DESKTOP_RELEASES_URL} target="_blank" rel="noopener noreferrer">
            <Download className="h-3.5 w-3.5" aria-hidden />
            Download the desktop app
          </a>
        </Button>
      </Floater>
    </div>
  );
}
