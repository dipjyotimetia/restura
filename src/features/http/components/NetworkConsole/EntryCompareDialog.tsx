'use client';

import { useMemo } from 'react';
import { Badge } from '@/components/ui/badge';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  detectLanguage,
  formatLongTimestamp,
  getStatusTextColor,
  httpLikeStatus,
} from '@/lib/shared/console-format';
import type { HeaderValues } from '@/lib/shared/http-headers';
import { lazyComponent } from '@/lib/shared/lazyComponent';
import { diffLines, type LineDiffEntry } from '@/lib/shared/line-diff';
import { cn } from '@/lib/shared/utils';
import type { ConsoleEntry } from '@/store/useConsoleStore';
import { StructuredRequestBody } from './EntryDetailParts';

interface EntryCompareDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  left: ConsoleEntry | null;
  right: ConsoleEntry | null;
}

const CodeEditor = lazyComponent(
  () => import('@/components/shared/CodeEditor'),
  <div className="h-[200px] bg-sp-surface-lo rounded-sp-card animate-pulse" />
);

interface HeaderDiffRow {
  key: string;
  leftValue: string | undefined;
  rightValue: string | undefined;
  changed: boolean;
}

function diffHeaders(a: HeaderValues, b: HeaderValues): HeaderDiffRow[] {
  const flat = (h: HeaderValues) => {
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(h)) {
      out[k.toLowerCase()] = Array.isArray(v) ? v.join(', ') : v;
    }
    return out;
  };
  const fa = flat(a);
  const fb = flat(b);
  const keys = new Set([...Object.keys(fa), ...Object.keys(fb)]);
  return Array.from(keys)
    .sort()
    .map((key) => ({
      key,
      leftValue: fa[key],
      rightValue: fb[key],
      changed: fa[key] !== fb[key],
    }));
}

export default function EntryCompareDialog({
  open,
  onOpenChange,
  left,
  right,
}: EntryCompareDialogProps) {
  const requestHeaderDiff = useMemo(() => {
    if (!left || !right) return [];
    return diffHeaders(left.request.headers, right.request.headers);
  }, [left, right]);

  const responseHeaderDiff = useMemo(() => {
    if (!left || !right) return [];
    return diffHeaders(left.response.headers, right.response.headers);
  }, [left, right]);

  // Unified line diffs across the bodies — only computed when both sides have
  // a body. The LCS routine bails out coarsely above MAX_DIFF_LINES so this
  // stays responsive for big payloads.
  const requestBodyDiff = useMemo<LineDiffEntry[]>(() => {
    if (!left || !right) return [];
    const a = left.request.body ?? '';
    const b = right.request.body ?? '';
    if (!a && !b) return [];
    return diffLines(a, b);
  }, [left, right]);

  const responseBodyDiff = useMemo<LineDiffEntry[]>(() => {
    if (!left || !right) return [];
    return diffLines(left.response.body, right.response.body);
  }, [left, right]);

  if (!left || !right) return null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="!max-w-[min(96vw,1400px)] !w-[min(96vw,1400px)] max-h-[90vh] flex flex-col p-0 gap-0">
        <DialogHeader className="py-3 pl-4 pr-14 border-b border-sp-line">
          <DialogTitle className="text-sm">Compare entries</DialogTitle>
          <DialogDescription className="sr-only">
            Side-by-side view of two captured entries; header differences are highlighted, and
            bodies are shown as a unified line diff below.
          </DialogDescription>
        </DialogHeader>
        <div className="grid grid-cols-2 max-sm:grid-cols-1 divide-x max-sm:divide-x-0 max-sm:divide-y divide-sp-line overflow-auto flex-1 content-start">
          {[left, right].map((entry, idx) => (
            <div
              key={idx}
              className="min-w-0 overflow-auto max-sm:overflow-visible p-4 space-y-4 text-xs"
            >
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <Badge variant="outline" className="text-sp-11 px-1.5 py-0 font-semibold">
                    {entry.request.method}
                  </Badge>
                  <span
                    className={cn(
                      'font-medium tabular-nums',
                      getStatusTextColor(httpLikeStatus(entry.protocol, entry.response.status))
                    )}
                  >
                    {httpLikeStatus(entry.protocol, entry.response.status) || 'ERR'}{' '}
                    {entry.response.statusText}
                  </span>
                  <span className="text-muted-foreground ml-auto">
                    {formatLongTimestamp(entry.timestamp)}
                  </span>
                </div>
                <div className="font-mono break-all bg-sp-surface-lo rounded-sp-btn p-2">
                  {entry.resolvedUrl ?? entry.request.url}
                </div>
                <div className="text-muted-foreground">
                  {entry.response.time}ms · {entry.response.size} B
                </div>
              </div>

              <div>
                <h4 className="text-xs font-semibold text-muted-foreground mb-1">
                  Request headers
                </h4>
                <div className="bg-sp-surface-lo rounded-sp-btn p-2 font-mono text-sp-11 space-y-0.5">
                  {requestHeaderDiff.length === 0 ? (
                    <span className="text-muted-foreground">No headers</span>
                  ) : (
                    requestHeaderDiff.map((row) => {
                      const value = idx === 0 ? row.leftValue : row.rightValue;
                      return (
                        <div
                          key={row.key}
                          className={cn(
                            'flex gap-2',
                            row.changed && 'bg-warning/10 -mx-2 px-2 rounded-sp-chip'
                          )}
                        >
                          <span className="text-sp-accent min-w-[120px]">{row.key}:</span>
                          <span
                            className={cn(
                              'break-all',
                              value === undefined && 'text-muted-foreground italic'
                            )}
                          >
                            {value ?? '(absent)'}
                          </span>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>

              <StructuredRequestBody request={entry.request} />
              {entry.request.body && (
                <div>
                  <h4 className="text-xs font-semibold text-muted-foreground mb-1">Request body</h4>
                  <div className="rounded-sp-card overflow-hidden border border-border">
                    <CodeEditor
                      value={entry.request.body}
                      language={detectLanguage(entry.request.body)}
                      readOnly
                      height="160px"
                      showCopyButton
                      minimap={false}
                    />
                  </div>
                </div>
              )}

              <div>
                <h4 className="text-xs font-semibold text-muted-foreground mb-1">
                  Response headers
                </h4>
                <div className="bg-sp-surface-lo rounded-sp-btn p-2 font-mono text-sp-11 space-y-0.5">
                  {responseHeaderDiff.length === 0 ? (
                    <span className="text-muted-foreground">No headers</span>
                  ) : (
                    responseHeaderDiff.map((row) => {
                      const value = idx === 0 ? row.leftValue : row.rightValue;
                      return (
                        <div
                          key={row.key}
                          className={cn(
                            'flex gap-2',
                            row.changed && 'bg-warning/10 -mx-2 px-2 rounded-sp-chip'
                          )}
                        >
                          <span className="text-sp-accent min-w-[120px]">{row.key}:</span>
                          <span
                            className={cn(
                              'break-all',
                              value === undefined && 'text-muted-foreground italic'
                            )}
                          >
                            {value ?? '(absent)'}
                          </span>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>

              {entry.response.body && (
                <div>
                  <h4 className="text-xs font-semibold text-muted-foreground mb-1">
                    Response body
                  </h4>
                  <div className="rounded-sp-card overflow-hidden border border-border">
                    <CodeEditor
                      value={entry.response.body.substring(0, 10000)}
                      language={detectLanguage(entry.response.body, entry.response.headers)}
                      readOnly
                      height="220px"
                      showCopyButton
                      minimap={false}
                    />
                  </div>
                </div>
              )}
            </div>
          ))}
        </div>

        {/* Inline body diffs (unified, full-width) — added on top of the
            side-by-side view because for bodies a unified diff is far more
            scannable than two columns. Headers stay side-by-side above. */}
        {(requestBodyDiff.length > 0 || responseBodyDiff.length > 0) && (
          <div className="border-t border-sp-line max-h-[40vh] overflow-auto">
            {requestBodyDiff.length > 0 && (
              <DiffSection title="Request body — inline diff" entries={requestBodyDiff} />
            )}
            {responseBodyDiff.length > 0 && (
              <DiffSection title="Response body — inline diff" entries={responseBodyDiff} />
            )}
          </div>
        )}

        <div className="px-4 py-2 border-t border-sp-line text-sp-11 text-muted-foreground">
          Highlighted rows show changed headers (side-by-side). Body changes are shown as a unified
          line diff below.
        </div>
      </DialogContent>
    </Dialog>
  );
}

function DiffSection({ title, entries }: { title: string; entries: LineDiffEntry[] }) {
  // Quick sanity: if every line is "equal", say so up front rather than
  // dumping the full body again.
  const allEqual = entries.every((e) => e.op === 'equal');
  return (
    <div className="px-4 py-3 border-b border-border/60 last:border-b-0 space-y-1.5">
      <h4 className="text-sp-11 font-semibold text-muted-foreground">{title}</h4>
      {allEqual ? (
        <p className="text-sp-11 text-muted-foreground italic">No differences.</p>
      ) : (
        <div className="font-mono text-sp-11 leading-relaxed rounded-sp-btn border border-sp-line bg-sp-surface-lo overflow-hidden">
          {entries.map((e, i) => (
            <div
              key={i}
              className={cn(
                'px-3 py-px whitespace-pre-wrap break-words',
                e.op === 'added' && 'bg-success/10 text-success',
                e.op === 'removed' && 'bg-danger/10 text-danger',
                e.op === 'equal' && 'text-sp-muted'
              )}
            >
              <span className="select-none inline-block w-3 mr-2 text-sp-muted">
                {e.op === 'added' ? '+' : e.op === 'removed' ? '−' : ' '}
              </span>
              {e.text || ' '}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
