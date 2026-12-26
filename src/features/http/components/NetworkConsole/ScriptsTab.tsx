'use client';

import { AlertCircle, CheckCircle2, XCircle } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { ScrollArea } from '@/components/ui/scroll-area';
import { formatClockTime } from '@/lib/shared/console-format';
import { cn } from '@/lib/shared/utils';
import type { ConsoleLog } from '@/store/useConsoleStore';
import { ConsoleEmpty } from './ConsoleEmpty';
import { type ShownScriptOutput, scriptOutputText } from './scriptOutput';

const LOG_TEXT: Record<ConsoleLog['type'], string> = {
  error: 'text-danger',
  warn: 'text-warning',
  info: 'text-foreground',
  log: 'text-foreground',
};

/** Says an error or a warning without relying on its colour. */
function LogIcon({ type }: { type: ConsoleLog['type'] }) {
  if (type === 'error') return <XCircle className="size-3.5 text-danger" aria-label="Error" />;
  if (type === 'warn')
    return <AlertCircle className="size-3.5 text-warning" aria-label="Warning" />;
  return null;
}

export default function ScriptsTab({ output }: { output: ShownScriptOutput }) {
  const { logs, tests, entry } = output;

  if (logs.length === 0 && tests.length === 0) {
    return (
      <ConsoleEmpty
        message={entry ? 'No script output for this request' : 'No script output yet'}
        help="What a request's scripts log, and the results of its tests."
      />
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
      <div className="flex shrink-0 items-center gap-3 border-b border-border px-3 py-1 text-sp-11 text-muted-foreground">
        {entry ? (
          <>
            <span className="min-w-0 truncate font-mono">
              {entry.request.method} {entry.resolvedUrl ?? entry.request.url}
            </span>
            <span className="shrink-0 tabular-nums">{formatClockTime(entry.timestamp)}</span>
          </>
        ) : (
          <span>Latest send</span>
        )}
        <Button variant="ghost" size="sm" className="ml-auto shrink-0" onClick={handleCopy}>
          Copy output
        </Button>
      </div>
      <ScrollArea className="min-h-0 flex-1">
        <div className="space-y-4 p-3 text-xs">
          {tests.length > 0 && (
            <ul aria-label="Test results" className="space-y-1">
              {tests.map((test, index) => (
                <li key={index} className="flex items-start gap-2">
                  {test.passed ? (
                    <CheckCircle2 className="size-4 shrink-0 text-success" aria-label="Passed" />
                  ) : (
                    <XCircle className="size-4 shrink-0 text-danger" aria-label="Failed" />
                  )}
                  <div className="min-w-0 break-words">
                    {test.name}
                    {test.error && <div className="font-mono text-danger">{test.error}</div>}
                  </div>
                </li>
              ))}
            </ul>
          )}
          {logs.length > 0 && (
            <ul aria-label="Logs" className="space-y-1 font-mono">
              {logs.map((log, index) => (
                <li key={index} className="flex items-start gap-2">
                  <span className="mt-0.5 flex size-3.5 shrink-0">
                    <LogIcon type={log.type} />
                  </span>
                  <span className="shrink-0 text-muted-foreground tabular-nums">
                    {formatClockTime(log.timestamp)}
                  </span>
                  <pre
                    className={cn(
                      'min-w-0 flex-1 whitespace-pre-wrap wrap-break-word font-mono',
                      LOG_TEXT[log.type]
                    )}
                  >
                    {log.message}
                  </pre>
                </li>
              ))}
            </ul>
          )}
        </div>
      </ScrollArea>
    </div>
  );
}
