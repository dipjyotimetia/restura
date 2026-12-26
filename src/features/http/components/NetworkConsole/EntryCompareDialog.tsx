'use client';

import { useMemo } from 'react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { MethodChip } from '@/components/ui/spatial';
import { diffBodies, prettyForDiff } from '@/lib/shared/bodyDiff';
import {
  detectLanguage,
  formatBytes,
  formatLongTimestamp,
  httpLikeStatus,
} from '@/lib/shared/console-format';
import type { HeaderValues } from '@/lib/shared/http-headers';
import { cn } from '@/lib/shared/utils';
import type { ConsoleEntry } from '@/store/useConsoleStore';
import { BodyDiffSection } from './BodyDiffSection';
import { CodeEditor, EntryPart, StatusText, StructuredRequestBody } from './EntryDetailParts';

interface EntryCompareDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  left: ConsoleEntry | null;
  right: ConsoleEntry | null;
}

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

function bodyDiff(left: string | undefined, right: string | undefined) {
  return left || right ? diffBodies(left ?? '', right ?? '') : null;
}

function HeaderDiff({
  title,
  rows,
  side,
}: {
  title: string;
  rows: HeaderDiffRow[];
  /** 0 is the left request, 1 the right one. */
  side: number;
}) {
  if (rows.length === 0) return null;
  return (
    <EntryPart title={title}>
      <div className="bg-sp-surface-lo rounded-sp-btn p-2 font-mono text-sp-11 space-y-0.5">
        {rows.map((row) => {
          const value = side === 0 ? row.leftValue : row.rightValue;
          return (
            <div
              key={row.key}
              className={cn('flex gap-2', row.changed && 'bg-warning/10 -mx-2 px-2')}
            >
              <span className="min-w-[120px] text-sp-text">{row.key}</span>
              <span className="break-all text-sp-muted">{value ?? '(absent)'}</span>
            </div>
          );
        })}
      </div>
    </EntryPart>
  );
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

  const requestBodyDiff = useMemo(
    () => bodyDiff(left?.request.body, right?.request.body),
    [left, right]
  );
  const responseBodyDiff = useMemo(
    () => bodyDiff(left?.response.body, right?.response.body),
    [left, right]
  );
  const responseBodies = useMemo(
    () => [left, right].map((entry) => prettyForDiff(entry?.response.body ?? '').slice(0, 10_000)),
    [left, right]
  );

  if (!left || !right) return null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="!max-w-[min(96vw,1400px)] !w-[min(96vw,1400px)] max-h-[90vh] flex flex-col p-0 gap-0">
        <DialogHeader className="py-3 pl-4 pr-14 border-b border-sp-line">
          <DialogTitle className="text-sm">Compare requests</DialogTitle>
          <DialogDescription className="sr-only">
            Two captured requests side by side. Headers that differ are highlighted, and body
            changes are listed line by line below.
          </DialogDescription>
        </DialogHeader>
        <div className="grid grid-cols-2 max-sm:grid-cols-1 divide-x max-sm:divide-x-0 max-sm:divide-y divide-sp-line overflow-auto flex-1 content-start">
          {[left, right].map((entry, idx) => (
            <div
              key={idx}
              className="min-w-0 overflow-auto max-sm:overflow-visible p-4 space-y-4 text-xs"
            >
              <div className="space-y-1.5">
                <div className="flex items-center gap-3">
                  <MethodChip method={entry.request.method} size="sm" />
                  <StatusText
                    status={httpLikeStatus(entry.protocol, entry.response.status)}
                    text={entry.response.statusText}
                  />
                  <span className="text-muted-foreground tabular-nums">
                    {entry.response.time}ms
                  </span>
                  <span className="text-muted-foreground tabular-nums">
                    {formatBytes(entry.response.size)}
                  </span>
                  <span className="text-muted-foreground ml-auto">
                    {formatLongTimestamp(entry.timestamp)}
                  </span>
                </div>
                <div className="font-mono break-all">{entry.resolvedUrl ?? entry.request.url}</div>
              </div>

              <HeaderDiff title="Request headers" rows={requestHeaderDiff} side={idx} />
              <StructuredRequestBody request={entry.request} />
              {entry.request.body && (
                <EntryPart title="Request body">
                  <CodeEditor
                    value={entry.request.body}
                    language={detectLanguage(entry.request.body)}
                    readOnly
                    height="160px"
                    showCopyButton
                    minimap={false}
                  />
                </EntryPart>
              )}

              <HeaderDiff title="Response headers" rows={responseHeaderDiff} side={idx} />

              {entry.response.body && (
                <EntryPart title="Response body">
                  <CodeEditor
                    value={responseBodies[idx] ?? ''}
                    language={detectLanguage(entry.response.body, entry.response.headers)}
                    readOnly
                    height="220px"
                    showCopyButton
                    minimap={false}
                  />
                </EntryPart>
              )}
            </div>
          ))}
        </div>

        {/* Inline body diffs (unified, full-width) — added on top of the
            side-by-side view because for bodies a unified diff is far more
            scannable than two columns. Headers stay side-by-side above. */}
        {(requestBodyDiff || responseBodyDiff) && (
          <div className="border-t border-sp-line max-h-[40vh] overflow-auto">
            {requestBodyDiff && (
              <BodyDiffSection title="Request body changes" diff={requestBodyDiff} />
            )}
            {responseBodyDiff && (
              <BodyDiffSection title="Response body changes" diff={responseBodyDiff} />
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
