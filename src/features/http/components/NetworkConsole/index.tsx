import {
  Cable,
  ChevronDown,
  ChevronUp,
  Download,
  HardDrive,
  Network,
  Pause,
  Play,
  Terminal,
  Trash2,
  Waypoints,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef } from 'react';
import { toast } from 'sonner';
import { useShallow } from 'zustand/react/shallow';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { usePhoneWorkspace } from '@/hooks/useNarrowWorkspace';
import { buildExportFile, downloadExportFile } from '@/lib/shared/console-export';
import { filterEntries } from '@/lib/shared/console-filter';
import { lazyComponent } from '@/lib/shared/lazyComponent';
import { isElectron } from '@/lib/shared/platform';
import { shortcutHint } from '@/lib/shared/shortcuts';
import { cn } from '@/lib/shared/utils';
import type { ConsoleLog, ConsoleTabId, ConsoleTest } from '@/store/useConsoleStore';
import { useConsoleStore } from '@/store/useConsoleStore';
import { useStreamTimelineStore } from '@/store/useStreamTimelineStore';
import FramesTab from './FramesTab';
import NetworkTab from './NetworkTab';
import ScriptsTab from './ScriptsTab';

const CLEAR_LABELS: Record<ConsoleTabId, string> = {
  network: 'network logs',
  frames: 'frames',
  timeline: 'timeline',
  disk: 'disk log',
  scripts: 'console',
};

// Disk tab is Electron-only — lazy so the web bundle never imports it.
const DiskTab = lazyComponent(
  () => import('./DiskTab'),
  <div className="h-full flex items-center justify-center text-muted-foreground text-xs">
    Loading…
  </div>
);

// Loaded when the tab is first opened, keeping it out of the entry chunk.
const TimelineTab = lazyComponent(
  () => import('./TimelineTab'),
  <div className="h-full flex items-center justify-center text-muted-foreground text-xs">
    Loading…
  </div>
);

// Vertical space reserved for app chrome (top bar, tab strip, status bar) plus
// a minimum usable request/response workspace. The console may not grow past
// (viewport − this), so expanding it never crushes the editor + response into
// an unusable sliver — the failure mode where switching request tabs showed
// nothing because the editor had collapsed to a few pixels.
const WORKSPACE_RESERVE_PX = 500;
const CONSOLE_MIN_PX = 120;
// A phone has no room to share: the open console leaves only the target bar showing.
const PHONE_HEIGHT = 'calc(100dvh - min(250px, 40dvh))';

function maxConsoleHeight(): number {
  return Math.max(CONSOLE_MIN_PX, window.innerHeight - WORKSPACE_RESERVE_PX);
}

interface NetworkConsoleProps {
  scriptLogs?: ConsoleLog[];
  tests?: ConsoleTest[];
  onClearScripts?: () => void;
}

export default function NetworkConsole({
  scriptLogs = [],
  tests,
  onClearScripts,
}: NetworkConsoleProps) {
  // Scoped subscriptions — an unscoped useConsoleStore() here would re-render
  // the whole panel (header, toolbar, resize handle, both tab portals) on
  // every streamed frame. FramesTab owns rendering; export additionally reads
  // the current safe frame evidence when the user explicitly requests NDJSON.
  const framesCount = useConsoleStore((s) => s.frames.length);
  const timelineCount = useStreamTimelineStore((s) => s.events.length);
  const clearTimeline = useStreamTimelineStore((s) => s.clear);
  const {
    entries,
    isExpanded,
    panelHeight,
    activeTab,
    preserveOnSend,
    captureEnabled,
    searchFilter,
    statusFilter,
    protocolFilter,
    runFilter,
    setExpanded,
    setPanelHeight,
    setActiveTab,
    setPreserveOnSend,
    setCaptureEnabled,
    clearEntries,
    clearFrames,
  } = useConsoleStore(
    useShallow((s) => ({
      entries: s.entries,
      isExpanded: s.isExpanded,
      panelHeight: s.panelHeight,
      activeTab: s.activeTab,
      preserveOnSend: s.preserveOnSend,
      captureEnabled: s.captureEnabled,
      searchFilter: s.searchFilter,
      statusFilter: s.statusFilter,
      protocolFilter: s.protocolFilter,
      runFilter: s.runFilter,
      setExpanded: s.setExpanded,
      setPanelHeight: s.setPanelHeight,
      setActiveTab: s.setActiveTab,
      setPreserveOnSend: s.setPreserveOnSend,
      setCaptureEnabled: s.setCaptureEnabled,
      clearEntries: s.clearEntries,
      clearFrames: s.clearFrames,
    }))
  );

  const isPhone = usePhoneWorkspace();
  const expandedHeight = isPhone ? PHONE_HEIGHT : panelHeight;
  const containerRef = useRef<HTMLDivElement>(null);
  // Ends an in-progress drag; also run on unmount so window listeners and the
  // body cursor never outlive the console (layout switch mid-drag).
  const endDragRef = useRef<(() => void) | null>(null);
  useEffect(() => () => endDragRef.current?.(), []);

  const handleResizeStart = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      endDragRef.current?.();
      document.body.style.cursor = 'row-resize';
      document.body.style.userSelect = 'none';

      const handleMove = (moveEvent: MouseEvent) => {
        if (!containerRef.current) return;
        const containerBottom = containerRef.current.getBoundingClientRect().bottom;
        const newHeight = containerBottom - moveEvent.clientY;
        const clampedHeight = Math.min(maxConsoleHeight(), Math.max(CONSOLE_MIN_PX, newHeight));
        setPanelHeight(clampedHeight);
      };

      const handleEnd = () => {
        document.body.style.cursor = '';
        document.body.style.userSelect = '';
        window.removeEventListener('mousemove', handleMove);
        window.removeEventListener('mouseup', handleEnd);
        endDragRef.current = null;
      };
      endDragRef.current = handleEnd;

      window.addEventListener('mousemove', handleMove);
      window.addEventListener('mouseup', handleEnd);
    },
    [setPanelHeight]
  );

  // Keep the console within the space budget — clamps an over-large persisted
  // height down on mount, and re-clamps when the window shrinks. Reads the live
  // height via getState() so the effect doesn't re-run on every resize tick.
  useEffect(() => {
    if (!isExpanded) return;
    const clamp = () => {
      const max = maxConsoleHeight();
      if (useConsoleStore.getState().panelHeight > max) setPanelHeight(max);
    };
    clamp();
    window.addEventListener('resize', clamp);
    return () => window.removeEventListener('resize', clamp);
  }, [isExpanded, setPanelHeight]);

  const handleClear = () => {
    if (activeTab === 'network') {
      clearEntries();
    } else if (activeTab === 'frames') {
      clearFrames();
    } else if (activeTab === 'timeline') {
      clearTimeline();
    } else {
      onClearScripts?.();
    }
  };

  const clearDisabled =
    (activeTab === 'network' && entries.length === 0) ||
    (activeTab === 'frames' && framesCount === 0) ||
    (activeTab === 'timeline' && timelineCount === 0) ||
    (activeTab === 'scripts' && scriptLogs.length === 0 && (!tests || tests.length === 0));

  // Filtered set mirrors what NetworkTab currently shows. Computed here too so
  // the export menu — which lives in the panel header, not inside NetworkTab —
  // can offer "Export filtered" without prop-drilling through the tab stack.
  const filteredEntries = useMemo(
    () =>
      filterEntries(entries, {
        query: searchFilter,
        statusFilter,
        protocolFilter,
        runFilter,
      }),
    [entries, searchFilter, statusFilter, protocolFilter, runFilter]
  );
  const filtersActive =
    searchFilter.trim() !== '' ||
    statusFilter !== 'all' ||
    protocolFilter !== 'all' ||
    runFilter !== 'all';

  const handleExport = (format: 'har' | 'ndjson' | 'curl', scope: 'all' | 'filtered' = 'all') => {
    const list = scope === 'filtered' ? filteredEntries : entries;
    if (list.length === 0) {
      toast.error('Nothing to export');
      return;
    }
    // Read frames at export time: subscribing would re-render the console per frame.
    const file = buildExportFile(format, list, useConsoleStore.getState().frames);
    downloadExportFile(file);
    toast.success(
      `Exported ${list.length - file.excludedEntries} ${scope === 'filtered' ? 'filtered ' : ''}entries to ${file.filename}` +
        (file.excludedEntries > 0 ? ` (${file.excludedEntries} incompatible entries excluded)` : '')
    );
  };

  const passedTests = tests?.filter((t) => t.passed).length ?? 0;
  const failedTests = (tests?.length ?? 0) - passedTests;
  const showDiskTab = isElectron();

  const renderActiveTab = () => {
    if (activeTab === 'network') return <NetworkTab />;
    if (activeTab === 'frames') return <FramesTab />;
    if (activeTab === 'timeline') return <TimelineTab />;
    if (activeTab === 'disk' && showDiskTab) return <DiskTab />;
    return <ScriptsTab logs={scriptLogs} {...(tests !== undefined && { tests })} />;
  };

  return (
    <TooltipProvider delayDuration={300}>
      <div
        ref={containerRef}
        className="flex flex-col bg-sp-surface relative z-10"
        style={{ height: isExpanded ? expandedHeight : 28 }}
      >
        {/* Resize handle — wider hit zone, visible grip. The padding is what
            makes the handle easy to grab; the visible thumb is purely cosmetic. */}
        {isExpanded && !isPhone && (
          <div
            className="absolute -top-2 left-0 right-0 h-4 cursor-row-resize z-20 flex items-center justify-center group focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            onMouseDown={handleResizeStart}
            onKeyDown={(e) => {
              const step = 20;
              if (e.key === 'ArrowUp') {
                e.preventDefault();
                setPanelHeight(Math.min(maxConsoleHeight(), panelHeight + step));
              } else if (e.key === 'ArrowDown') {
                e.preventDefault();
                setPanelHeight(Math.max(CONSOLE_MIN_PX, panelHeight - step));
              }
            }}
            role="separator"
            aria-orientation="horizontal"
            aria-label="Resize console panel"
            aria-valuenow={Math.round(panelHeight)}
            aria-valuemin={CONSOLE_MIN_PX}
            aria-valuemax={Math.round(maxConsoleHeight())}
            tabIndex={0}
          >
            <div className="h-1 w-10 rounded-full bg-sp-line group-hover:bg-sp-accent/60 group-focus-visible:bg-sp-accent/60 transition-colors" />
          </div>
        )}

        {/* Header */}
        <div className="flex items-center justify-between gap-3 px-3 h-7 pointer-coarse:h-9 shrink-0 max-sm:overflow-x-auto no-scrollbar">
          <div className="flex items-center gap-3">
            <span className="text-sp-11 font-mono text-sp-dim select-none">Console</span>
            {isExpanded && (
              <Tabs
                value={activeTab === 'disk' && !showDiskTab ? 'network' : activeTab}
                onValueChange={(v) => setActiveTab(v as ConsoleTabId)}
              >
                <TabsList className="h-7 px-0 border-none bg-transparent gap-0">
                  <TabsTrigger value="network" className="text-sp-11 h-7 px-2 font-medium">
                    <Network className="h-3 w-3 mr-1.5" />
                    Network
                    {entries.length > 0 && (
                      <Badge variant="secondary" className="ml-1.5 text-sp-11 h-4 px-1">
                        {entries.length}
                      </Badge>
                    )}
                  </TabsTrigger>
                  <TabsTrigger value="frames" className="text-sp-11 h-7 px-2 font-medium">
                    <Cable className="h-3 w-3 mr-1.5" />
                    Frames
                    {framesCount > 0 && (
                      <Badge variant="secondary" className="ml-1.5 text-sp-11 h-4 px-1">
                        {framesCount}
                      </Badge>
                    )}
                  </TabsTrigger>
                  <TabsTrigger value="timeline" className="text-sp-11 h-7 px-2 font-medium">
                    <Waypoints className="h-3 w-3 mr-1.5" />
                    Timeline
                    {timelineCount > 0 && (
                      <Badge variant="secondary" className="ml-1.5 text-sp-11 h-4 px-1">
                        {timelineCount}
                      </Badge>
                    )}
                  </TabsTrigger>
                  {showDiskTab && (
                    <TabsTrigger value="disk" className="text-sp-11 h-7 px-2 font-medium">
                      <HardDrive className="h-3 w-3 mr-1.5" />
                      Disk
                    </TabsTrigger>
                  )}
                  <TabsTrigger value="scripts" className="text-sp-11 h-7 px-2 font-medium">
                    <Terminal className="h-3 w-3 mr-1.5" />
                    Scripts
                    {(scriptLogs.length > 0 || (tests && tests.length > 0)) && (
                      <span className="ml-1.5 flex items-center gap-1">
                        {scriptLogs.length > 0 && (
                          <Badge variant="secondary" className="text-sp-11 h-4 px-1">
                            {scriptLogs.length}
                          </Badge>
                        )}
                        {tests && tests.length > 0 && (
                          <Badge
                            variant="outline"
                            className={cn(
                              'text-sp-11 h-4 px-1',
                              failedTests > 0
                                ? 'bg-danger/10 text-danger border-danger/30'
                                : 'bg-success/10 text-success border-success/30'
                            )}
                          >
                            {passedTests}/{tests.length}
                          </Badge>
                        )}
                      </span>
                    )}
                  </TabsTrigger>
                </TabsList>
              </Tabs>
            )}
          </div>

          <div className="flex items-center gap-2">
            {!captureEnabled && (
              <Badge
                variant="outline"
                className="text-sp-11 h-4 px-1.5 bg-warning/10 text-warning border-warning/30"
              >
                Paused
              </Badge>
            )}
            {isExpanded && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon"
                    onClick={() => setCaptureEnabled(!captureEnabled)}
                    className={cn('h-5 w-5', !captureEnabled && 'text-warning')}
                    aria-label={captureEnabled ? 'Pause capture' : 'Resume capture'}
                    aria-pressed={!captureEnabled}
                  >
                    {captureEnabled ? <Pause className="h-3 w-3" /> : <Play className="h-3 w-3" />}
                  </Button>
                </TooltipTrigger>
                <TooltipContent>
                  <p>
                    {captureEnabled
                      ? 'Pause capture — new entries and frames are dropped while paused'
                      : 'Resume capture'}
                  </p>
                </TooltipContent>
              </Tooltip>
            )}

            {isExpanded && activeTab === 'network' && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <label
                    htmlFor="network-console-preserve-log"
                    className="flex items-center gap-1.5 text-sp-11 text-muted-foreground cursor-pointer select-none"
                  >
                    <Switch
                      id="network-console-preserve-log"
                      checked={preserveOnSend}
                      onCheckedChange={setPreserveOnSend}
                      className="h-3.5 w-7 data-[state=checked]:bg-primary/80"
                      aria-label="Preserve log across requests"
                    />
                    <span>Preserve log</span>
                  </label>
                </TooltipTrigger>
                <TooltipContent>
                  <p>When off, prior entries are cleared on each new send.</p>
                </TooltipContent>
              </Tooltip>
            )}

            {isExpanded && activeTab === 'network' && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon"
                    disabled={entries.length === 0}
                    className="h-5 w-5"
                    aria-label="Export entries"
                    title="Export entries"
                  >
                    <Download className="h-3 w-3" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-56">
                  <DropdownMenuLabel className="text-sp-11">
                    Export all ({entries.length})
                  </DropdownMenuLabel>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onClick={() => handleExport('har', 'all')}>
                    HAR 1.2 (.har)
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => handleExport('ndjson', 'all')}>
                    NDJSON (.ndjson)
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => handleExport('curl', 'all')}>
                    cURL batch (.sh)
                  </DropdownMenuItem>
                  {filtersActive && (
                    <>
                      <DropdownMenuSeparator />
                      <DropdownMenuLabel className="text-sp-11">
                        Export filtered ({filteredEntries.length})
                      </DropdownMenuLabel>
                      <DropdownMenuItem
                        disabled={filteredEntries.length === 0}
                        onClick={() => handleExport('har', 'filtered')}
                      >
                        HAR 1.2 (.har)
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        disabled={filteredEntries.length === 0}
                        onClick={() => handleExport('ndjson', 'filtered')}
                      >
                        NDJSON (.ndjson)
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        disabled={filteredEntries.length === 0}
                        onClick={() => handleExport('curl', 'filtered')}
                      >
                        cURL batch (.sh)
                      </DropdownMenuItem>
                    </>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            )}

            {isExpanded && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon"
                    onClick={handleClear}
                    disabled={clearDisabled}
                    className="h-5 w-5"
                    aria-label={`Clear ${CLEAR_LABELS[activeTab]}`}
                  >
                    <Trash2 className="h-3 w-3" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>
                  <p>Clear {CLEAR_LABELS[activeTab]}</p>
                </TooltipContent>
              </Tooltip>
            )}

            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  onClick={() => setExpanded(!isExpanded)}
                  className="h-5 w-5"
                  aria-label={`${isExpanded ? 'Collapse' : 'Expand'} console`}
                  aria-expanded={isExpanded}
                >
                  {isExpanded ? (
                    <ChevronDown className="h-3 w-3" />
                  ) : (
                    <ChevronUp className="h-3 w-3" />
                  )}
                </Button>
              </TooltipTrigger>
              <TooltipContent>
                <p>
                  {isExpanded ? 'Collapse' : 'Expand'} console ({shortcutHint('toggle-console')})
                </p>
              </TooltipContent>
            </Tooltip>
          </div>
        </div>

        {isExpanded && <div className="flex-1 overflow-hidden">{renderActiveTab()}</div>}
      </div>
    </TooltipProvider>
  );
}
