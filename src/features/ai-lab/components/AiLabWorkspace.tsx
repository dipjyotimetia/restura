import {
  ArrowLeft,
  BarChart3,
  Bot,
  Database,
  Gauge,
  type LucideIcon,
  PlaySquare,
  Trophy,
  Workflow,
} from 'lucide-react';
import { useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { DESKTOP_RELEASES_URL } from '@/components/shared/WebNativeDownloadBanner';
import { Button } from '@/components/ui/button';
import { Floater } from '@/components/ui/spatial';
import { useUrlChoice } from '@/hooks/useUrlChoice';
import { hasCapability } from '@/lib/shared/capabilityHere';
import { isModalOpen } from '@/lib/shared/modal';
import { getPlatform, isElectron } from '@/lib/shared/platform';
import { cn } from '@/lib/shared/utils';
import { useAiLabStore } from '../store/useAiLabStore';
import { AI_LAB_TABS, type AiLabTab, useAiLabUiStore } from '../store/useAiLabUiStore';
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

const SECTIONS: Record<AiLabTab, { label: string; icon: LucideIcon }> = {
  playground: { label: 'Playground', icon: PlaySquare },
  agents: { label: 'Agents', icon: Workflow },
  datasets: { label: 'Datasets', icon: Database },
  evals: { label: 'Evals', icon: Gauge },
  arena: { label: 'Arena', icon: Trophy },
  reports: { label: 'Reports', icon: BarChart3 },
  providers: { label: 'Models', icon: Bot },
};

const hasAny = (records: Record<string, unknown>) => Object.keys(records).length > 0;

export default function AiLabWorkspace() {
  const navigate = useNavigate();
  const lastTab = useAiLabUiStore((state) => state.tab);
  const setTab = useAiLabUiStore((state) => state.setTab);
  // The URL wins (a link, a refresh, Back); without one, the last open section.
  const [tab] = useUrlChoice('view', AI_LAB_TABS, lastTab);
  useEffect(() => setTab(tab), [tab, setTab]);

  const hasModels = useAiLabStore((state) =>
    Object.values(state.providers).some((provider) => provider.models.length > 0)
  );
  const hasDatasets = useAiLabStore((state) => hasAny(state.datasets));
  const hasRunPrompt = useAiLabStore((state) => state.recentModelKeys.length > 0);
  const hasReports = useAiLabStore((state) => hasAny(state.runReports));
  const hasEvalRuns = useEvalRunStore((state) => hasAny(state.runs));
  const hasArenaRuns = useArenaStore((state) => hasAny(state.runs));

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
        const digit = /^Digit([1-9])$/.exec(event.code)?.[1];
        const next = digit && AI_LAB_TABS[Number(digit) - 1];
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
        className="flex shrink-0 select-none items-center gap-2 px-3.5"
      >
        {showTrafficLights && <span className="block w-14 shrink-0" aria-hidden />}
        <Button
          variant="ghost"
          size="icon-sm"
          onClick={() => navigate('/')}
          aria-label="Back to requests"
          title="Back to requests"
          style={region('no-drag')}
        >
          <ArrowLeft />
        </Button>
        <h1 className="text-sp-14 font-semibold">AI Lab</h1>
      </header>

      {!hasCapability('aiLab.basic') ? (
        <DesktopOnly />
      ) : (
        <div className="flex min-h-0 flex-1 gap-pane px-pane pb-pane">
          <nav
            aria-label="AI Lab sections"
            className="sp-floater relative flex w-44 shrink-0 flex-col overflow-y-auto rounded-sp-panel p-2 max-[1000px]:w-14"
          >
            <div className="space-y-1">
              {AI_LAB_TABS.map((value, index) => {
                const { label, icon: Icon } = SECTIONS[value];
                const active = value === tab;
                return (
                  <button
                    key={value}
                    type="button"
                    aria-label={label}
                    aria-current={active ? 'page' : undefined}
                    title={`${label} (Alt+${index + 1})`}
                    onClick={() => setTab(value)}
                    className={cn(
                      'flex w-full items-center gap-2.5 rounded-sp-btn px-2.5 py-2 text-left text-sp-13 font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sp-accent max-[1000px]:justify-center max-[1000px]:px-2',
                      active
                        ? 'bg-sp-active text-sp-text'
                        : 'text-sp-muted hover:bg-sp-hover hover:text-sp-text'
                    )}
                  >
                    <Icon className="size-4 shrink-0" aria-hidden />
                    <span className="truncate max-[1000px]:hidden">{label}</span>
                  </button>
                );
              })}
            </div>

            <div className="max-[1000px]:hidden">
              <FirstRunChecklist
                steps={[
                  { label: 'Add a model', done: hasModels, tab: 'providers' },
                  { label: 'Run a prompt', done: hasRunPrompt, tab: 'playground' },
                  { label: 'Save a dataset', done: hasDatasets, tab: 'datasets' },
                  {
                    label: 'Run an eval',
                    done: hasEvalRuns || hasArenaRuns || hasReports,
                    tab: 'evals',
                  },
                ]}
                onOpen={setTab}
              />
            </div>
          </nav>

          <main
            className="min-h-0 min-w-0 flex-1 overflow-hidden"
            aria-label={`${SECTIONS[tab].label} workspace`}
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

function DesktopOnly() {
  return (
    <div className="flex flex-1 items-center justify-center p-8">
      <Floater className="flex flex-col items-center gap-4 p-8 text-center">
        <h2 className="text-sp-16 font-semibold text-sp-text">AI Lab needs the desktop app</h2>
        <p className="text-sp-13 text-sp-muted">
          Compare models, run evals and test agents with your own provider keys or local models.
        </p>
        <Button asChild size="sm">
          <a href={DESKTOP_RELEASES_URL} target="_blank" rel="noopener noreferrer">
            Download the desktop app
          </a>
        </Button>
      </Floater>
    </div>
  );
}
