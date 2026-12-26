import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { HelpTip } from '@/components/ui/spatial';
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
 * Scripts for an SSE tab (#899). The live stream keeps running without them;
 * "Run test script" makes one bounded capture through the registry runner (`sseRunRequest`)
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

  const status = running
    ? 'Capturing events for 5 s…'
    : lastRun && lastRun.tabId === activeTabId
      ? lastRun.text
      : null;

  return (
    <ScriptsDrawer
      preRequestScript={request.preRequestScript ?? ''}
      testScript={request.testScript ?? ''}
      onPreRequestScriptChange={(preRequestScript) => onChange({ preRequestScript })}
      onTestScriptChange={(testScript) => onChange({ testScript })}
      hint={status}
      action={
        <>
          <HelpTip label="running the test script">
            Runs the pre-request script, collects events for 5 seconds, then runs the test script on
            them.
          </HelpTip>
          <Button
            variant="outline"
            size="sm"
            onClick={() => void handleRun()}
            disabled={running || request.url.trim() === ''}
          >
            Run test script
          </Button>
        </>
      }
    />
  );
}

export default SseScriptsBar;
