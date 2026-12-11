import { FlaskConical } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { useRequestRunner } from '@/features/registry/useRequestRunner';
import { ScriptsDrawer } from '@/features/scripts/components/ScriptsDrawer';
import { formatBytes, formatTime } from '@/lib/shared/utils';
import { useActiveTabId } from '@/store/selectors';
import type { SseRequest } from '@/types';

interface SseScriptsBarProps {
  request: SseRequest;
  onChange: (patch: Partial<SseRequest>) => void;
  /** Checks that must pass before a run connects (e.g. the cleartext prompt). */
  beforeRun: () => Promise<boolean>;
}

interface LastRun {
  tabId: string;
  text: string;
}

function isAbort(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError';
}

/**
 * Scripts for an SSE tab (#899). The live Stream keeps running without them;
 * Run makes one bounded capture through the registry runner (`sseRunRequest`)
 * — 5 s, the request's event filter, pre-request script before connecting and
 * test script over the captured events — exactly as a collection run and
 * `restura run` do, and its test results show here.
 */
export function SseScriptsBar({ request, onChange, beforeRun }: SseScriptsBarProps) {
  const { run } = useRequestRunner();
  const activeTabId = useActiveTabId();
  const [runningTab, setRunningTab] = useState<string | null>(null);
  const [lastRun, setLastRun] = useState<LastRun | null>(null);
  const running = runningTab !== null && runningTab === activeTabId;

  const handleRun = async () => {
    if (!activeTabId || !(await beforeRun())) return;
    const tabId = activeTabId;
    setRunningTab(tabId);
    try {
      const { response } = await run(request, 'sse');
      setLastRun({
        tabId,
        text:
          response.status === 0
            ? `Last run failed: ${response.statusText || 'no response'}`
            : `Last run: ${formatBytes(response.size)} of event data in ${formatTime(response.time)}`,
      });
    } catch (error) {
      if (!isAbort(error)) {
        toast.error('SSE run failed', {
          description: error instanceof Error ? error.message : String(error),
        });
      }
    } finally {
      setRunningTab((current) => (current === tabId ? null : current));
    }
  };

  const hint = running
    ? 'Capturing events for 5 s…'
    : lastRun && lastRun.tabId === activeTabId
      ? lastRun.text
      : 'Run captures events for 5 s, then runs the test script';

  return (
    <ScriptsDrawer
      preRequestScript={request.preRequestScript ?? ''}
      testScript={request.testScript ?? ''}
      onPreRequestScriptChange={(preRequestScript) => onChange({ preRequestScript })}
      onTestScriptChange={(testScript) => onChange({ testScript })}
      hint={hint}
      action={
        <Button
          variant="outline"
          size="sm"
          className="h-7 text-xs"
          onClick={() => void handleRun()}
          disabled={running || request.url.trim() === ''}
          aria-label="Run with scripts"
        >
          <FlaskConical className="mr-1.5 h-3 w-3" aria-hidden="true" />
          Run
        </Button>
      }
    />
  );
}

export default SseScriptsBar;
