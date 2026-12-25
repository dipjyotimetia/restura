import { ChevronDown, ChevronRight } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import type { UseGrpcSchemaDrift } from '@/features/grpc/hooks/useGrpcSchemaDrift';
import { cn } from '@/lib/shared/utils';

function summary(breaking: number, nonBreaking: number): string {
  const parts: string[] = [];
  if (breaking > 0) parts.push(`${breaking} breaking`);
  if (nonBreaking > 0) parts.push(`${nonBreaking} non-breaking`);
  return parts.join(', ');
}

/**
 * "The server's schema changed" notice (#937). Shown when re-reflecting a gRPC
 * server returns a schema that differs from the request's saved snapshot;
 * lists each classified change and lets the user use the new schema or keep
 * the saved one.
 */
export function GrpcSchemaDriftBanner({ drift: state }: { drift: UseGrpcSchemaDrift }) {
  const [open, setOpen] = useState(false);
  const drift = state.drift;
  if (!drift) return null;
  const { diff } = drift;
  const breaking = diff.breaking > 0;

  return (
    <div
      role="status"
      aria-label="gRPC schema drift"
      className={cn(
        'mx-3 mt-3 rounded-sp-card text-sp-12',
        breaking ? 'bg-danger/10 text-danger' : 'bg-warning/10 text-sp-text'
      )}
    >
      <div className="flex flex-wrap items-center gap-1.5 py-1.5 pr-1.5 pl-3">
        <span className="min-w-0 flex-1">
          The server's schema changed: {summary(diff.breaking, diff.nonBreaking)}
        </span>
        <Button variant="ghost" size="sm" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
          {open ? <ChevronDown /> : <ChevronRight />}
          Details
        </Button>
        <Button variant="ghost" size="sm" onClick={state.dismiss}>
          Keep saved schema
        </Button>
        <Button variant="outline" size="sm" onClick={state.accept}>
          Use new schema
        </Button>
      </div>
      {open && (
        <ul className="max-h-48 space-y-1 overflow-auto px-3 pb-2">
          {diff.changes.map((c) => (
            <li key={`${c.rule}:${c.path}`} className="flex gap-2">
              <span
                className={cn(
                  'w-24 shrink-0',
                  c.severity === 'breaking' ? 'text-danger' : 'text-sp-muted'
                )}
              >
                {c.severity === 'breaking' ? 'Breaking' : 'Non-breaking'}
              </span>
              <span className="min-w-0 break-words text-sp-text">
                {!c.message.includes(c.path) && (
                  <code className="mr-2 font-mono text-sp-11-5 text-sp-muted">{c.path}</code>
                )}
                {c.message}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
