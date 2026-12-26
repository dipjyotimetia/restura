'use client';

import { useMemo } from 'react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { ScrollArea } from '@/components/ui/scroll-area';
import { MethodChip } from '@/components/ui/spatial';
import { formatLongTimestamp, httpLikeStatus } from '@/lib/shared/console-format';
import { parseRequestCookies, parseResponseCookies } from '@/lib/shared/cookie-parser';
import type { ConsoleEntry } from '@/store/useConsoleStore';
import {
  BodyPart,
  HeaderPart,
  type Headers,
  RequestCookiePart,
  ResponseCookiePart,
  StatusText,
  StructuredRequestBody,
} from './EntryDetailParts';

/** Characters of a body the editor gets here. */
const BODY_LIMIT = 100 * 1024;

interface EntryExpandDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  entry: ConsoleEntry | null;
}

/**
 * Full-screen view of a single console entry: the parts of the drawer's detail
 * pane side by side, at sizes that make large headers and bodies readable.
 */
export default function EntryExpandDialog({ open, onOpenChange, entry }: EntryExpandDialogProps) {
  const reqCookies = useMemo(
    () => (entry ? parseRequestCookies(entry.request.headers as Headers) : []),
    [entry]
  );
  const resCookies = useMemo(() => (entry ? parseResponseCookies(entry.response) : []), [entry]);

  if (!entry) return null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="!max-w-[min(96vw,1400px)] !w-[min(96vw,1400px)] max-h-[92vh] flex flex-col p-0 gap-0">
        {/* pr-14 reserves the top-right corner for DialogContent's absolute close button */}
        <DialogHeader className="py-3 pl-6 pr-14 border-b border-border">
          <DialogTitle className="text-sm flex items-center gap-x-3 gap-y-1.5 whitespace-nowrap max-sm:flex-wrap">
            <MethodChip method={entry.request.method} size="sm" />
            <StatusText
              status={httpLikeStatus(entry.protocol, entry.response.status)}
              text={entry.response.statusText}
            />
            <span className="font-mono text-xs text-muted-foreground truncate flex-1 max-sm:order-last max-sm:basis-full">
              {entry.resolvedUrl ?? entry.request.url}
            </span>
            <span className="text-xs text-muted-foreground tabular-nums">
              {entry.response.time}ms
            </span>
            <span className="text-xs text-muted-foreground">
              {formatLongTimestamp(entry.timestamp)}
            </span>
          </DialogTitle>
          <DialogDescription className="sr-only">
            The captured request and response, including headers, cookies, and body.
          </DialogDescription>
        </DialogHeader>
        <ScrollArea className="flex-1">
          <div className="grid grid-cols-1 lg:grid-cols-2 divide-sp-line max-lg:divide-y lg:divide-x">
            <div className="min-w-0 p-5 space-y-4">
              <h3 className="text-sm font-semibold">Request</h3>
              <HeaderPart headers={entry.request.headers as Headers} />
              <RequestCookiePart cookies={reqCookies} />
              <StructuredRequestBody request={entry.request} />
              {entry.request.body && (
                <BodyPart
                  value={entry.request.body}
                  headers={entry.request.headers as Headers}
                  height="320px"
                  limit={BODY_LIMIT}
                />
              )}
            </div>
            <div className="min-w-0 p-5 space-y-4">
              <h3 className="text-sm font-semibold">Response</h3>
              <HeaderPart headers={entry.response.headers} />
              <ResponseCookiePart cookies={resCookies} />
              {entry.response.body && (
                <BodyPart
                  value={entry.response.body}
                  size={entry.response.size}
                  headers={entry.response.headers}
                  height="420px"
                  limit={BODY_LIMIT}
                />
              )}
            </div>
          </div>
        </ScrollArea>
      </DialogContent>
    </Dialog>
  );
}
