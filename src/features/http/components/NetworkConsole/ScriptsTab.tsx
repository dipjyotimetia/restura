'use client';

import { AlertCircle, CheckCircle2, Copy, History, Info, Terminal, XCircle } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Stagger, StaggerItem } from '@/components/ui/motion';
import { ScrollArea } from '@/components/ui/scroll-area';
import { formatClockTime } from '@/lib/shared/console-format';
import type { ConsoleLog } from '@/store/useConsoleStore';
import { type ShownScriptOutput, scriptOutputText } from './scriptOutput';

const LOG_STYLES: Record<ConsoleLog['type'], { icon: typeof Info; tone: string; text: string }> = {
  error: { icon: XCircle, tone: 'text-danger', text: 'text-danger' },
  warn: { icon: AlertCircle, tone: 'text-warning', text: 'text-warning' },
  info: { icon: Info, tone: 'text-info', text: 'text-info' },
  log: { icon: Terminal, tone: 'text-muted-foreground', text: 'text-foreground' },
};

export default function ScriptsTab({ output }: { output: ShownScriptOutput }) {
  const { logs, tests, entry } = output;

  if (logs.length === 0 && tests.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center h-full text-muted-foreground py-8 px-4 text-center">
        <Terminal className="h-6 w-6 mb-2.5 text-sp-dim" />
        <p className="font-medium text-sm">
          {entry ? 'No script output for this request' : 'No console output'}
        </p>
        <p className="text-xs mt-1">
          {entry
            ? 'Its scripts logged nothing and ran no tests, or it has no scripts.'
            : 'Logs and test results from the latest send appear here.'}
        </p>
      </div>
    );
  }

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(scriptOutputText(output));
      toast.success('Script output copied');
    } catch {
      toast.error('Failed to copy');
    }
  };

  return (
    <div className="flex h-full flex-col">
      <div className="flex shrink-0 items-center gap-1.5 border-b border-border px-4 py-1 text-sp-11 text-muted-foreground">
        <History className="h-3 w-3 shrink-0" aria-hidden="true" />
        <span className="min-w-0 truncate font-mono">
          {entry
            ? `${entry.request.method} ${entry.resolvedUrl ?? entry.request.url}`
            : 'Latest send'}
        </span>
        {entry && <span className="shrink-0 tabular-nums">{formatClockTime(entry.timestamp)}</span>}
        <Button
          variant="ghost"
          size="sm"
          className="ml-auto h-6 shrink-0 px-2 text-sp-11"
          onClick={handleCopy}
        >
          <Copy className="h-3 w-3" />
          Copy
        </Button>
      </div>
      <ScrollArea className="min-h-0 flex-1">
        <div className="p-4 font-mono text-xs space-y-2">
          {tests.length > 0 && (
            <div className="mb-4">
              <div className="text-muted-foreground font-semibold mb-3 flex items-center gap-2">
                <div className="h-1 w-1 rounded-full bg-primary" />
                Test Results
              </div>
              <Stagger className="space-y-2">
                {tests.map((test, index) => (
                  <StaggerItem
                    key={index}
                    className={`flex items-start gap-2.5 px-3 py-2 rounded-sp-card border transition-all ${
                      test.passed
                        ? 'bg-success/5 border-success/20 hover:bg-success/10'
                        : 'bg-danger/5 border-danger/20 hover:bg-danger/10'
                    }`}
                  >
                    {test.passed ? (
                      <CheckCircle2 className="h-4 w-4 text-success shrink-0 mt-0.5" />
                    ) : (
                      <XCircle className="h-4 w-4 text-danger shrink-0 mt-0.5" />
                    )}
                    <div className="flex-1 min-w-0">
                      <div
                        className={`font-medium ${test.passed ? 'text-success' : 'text-danger'}`}
                      >
                        {test.name}
                      </div>
                      {test.error && <div className="text-danger text-xs mt-1">{test.error}</div>}
                    </div>
                  </StaggerItem>
                ))}
              </Stagger>
            </div>
          )}

          <Stagger show={logs.length > 0}>
            {logs.map((log, index) => {
              const { icon: Icon, tone, text } = LOG_STYLES[log.type];
              return (
                <StaggerItem
                  key={index}
                  className="flex items-start gap-2.5 px-2.5 py-1.5 rounded-sp-btn hover:bg-sp-hover transition-colors"
                >
                  <Icon className={`h-4 w-4 shrink-0 ${tone}`} />
                  <span className="text-muted-foreground text-sp-11 font-medium shrink-0 mt-0.5 px-2 py-0.5 rounded-sp-chip bg-sp-surface-lo">
                    {formatClockTime(log.timestamp)}
                  </span>
                  <pre
                    className={`flex-1 whitespace-pre-wrap wrap-break-word ${text} leading-relaxed`}
                  >
                    {log.message}
                  </pre>
                </StaggerItem>
              );
            })}
          </Stagger>
        </div>
      </ScrollArea>
    </div>
  );
}
