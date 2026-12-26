'use client';

import { Maximize2 } from 'lucide-react';
import { useMemo } from 'react';
import { TimingBreakdown } from '@/components/shared/TimingBreakdown';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { type CodeGeneratorType, codeGenerators } from '@/lib/shared/codeGenerators';
import { formatClockTime, httpLikeStatus } from '@/lib/shared/console-format';
import { parseRequestCookies, parseResponseCookies } from '@/lib/shared/cookie-parser';
import { isElectron } from '@/lib/shared/platform';
import { timingSegments } from '@/lib/shared/responseTimingSegments';
import type { ConsoleEntry } from '@/store/useConsoleStore';
import { getConsoleEntryActions } from '@/store/useConsoleStore';
import { ConsoleEmpty } from './ConsoleEmpty';
import {
  BodyPart,
  CopyButton,
  EntryPart,
  HeaderPart,
  type Headers,
  RequestCookiePart,
  ResponseCookiePart,
  StatusText,
  StructuredRequestBody,
} from './EntryDetailParts';

/** Characters of a body the small editors here get; the full-screen view shows more. */
const BODY_LIMIT = 10 * 1024;

interface NetworkEntryDetailProps {
  compareCount: number;
  entry: ConsoleEntry | undefined;
  onCompare: () => void;
  onCopyAsCode: (generator: CodeGeneratorType) => void;
  onCopyCurl: () => void;
  onExpand: () => void;
  onOpenCopy: () => void;
}

export default function NetworkEntryDetail({
  compareCount,
  entry,
  onCompare,
  onCopyAsCode,
  onCopyCurl,
  onExpand,
  onOpenCopy,
}: NetworkEntryDetailProps) {
  const requestCookies = useMemo(
    () => (entry ? parseRequestCookies(entry.request.headers as Headers) : []),
    [entry]
  );
  const responseCookies = useMemo(
    () => (entry ? parseResponseCookies(entry.response) : []),
    [entry]
  );

  const compareButton = compareCount === 2 && (
    <Button variant="outline" size="sm" onClick={() => onCompare()}>
      Compare selected
    </Button>
  );

  if (!entry) {
    return (
      <ConsoleEmpty message="Select a request to see its details">{compareButton}</ConsoleEmpty>
    );
  }
  const actions = getConsoleEntryActions(entry);
  const url = entry.resolvedUrl ?? entry.request.url;

  return (
    <Tabs defaultValue="response" className="h-full flex flex-col">
      <div className="px-3 max-sm:px-2 py-1.5 border-b border-sp-line flex flex-wrap items-center gap-x-3 gap-y-1">
        <TabsList className="h-8 rounded-sp-btn p-0.5">
          <TabsTrigger value="request" className="text-xs rounded-sp-chip">
            Request
          </TabsTrigger>
          <TabsTrigger value="response" className="text-xs rounded-sp-chip">
            Response
          </TabsTrigger>
        </TabsList>
        <StatusText
          status={httpLikeStatus(entry.protocol, entry.response.status)}
          text={entry.response.statusText}
        />
        <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
          {entry.response.time}ms
        </span>
        {entry.bodyTruncated && (
          <span
            className="shrink-0 rounded-sp-chip bg-warning/10 px-1.5 text-sp-11 text-warning"
            title="The body was over the console's limit, so only its start was kept"
          >
            Body cut
          </span>
        )}
        <div className="ml-auto flex items-center gap-1">
          {compareButton}
          {actions.openNativeDraft && (
            <Button
              variant="ghost"
              size="sm"
              onClick={onOpenCopy}
              title="Credentials are left out and nothing is sent"
            >
              Open copy in new tab
            </Button>
          )}
          {actions.copyCode && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="sm">
                  Copy as
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-48">
                <DropdownMenuItem className="text-xs" onClick={onCopyCurl}>
                  cURL
                </DropdownMenuItem>
                {(
                  Object.entries(codeGenerators) as Array<
                    [CodeGeneratorType, (typeof codeGenerators)[CodeGeneratorType]]
                  >
                )
                  .filter(([key]) => key !== 'curl')
                  .map(([key, gen]) => (
                    <DropdownMenuItem
                      key={key}
                      className="text-xs"
                      onClick={() => onCopyAsCode(key)}
                    >
                      {gen.name}
                    </DropdownMenuItem>
                  ))}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={() => onExpand()}
            title="Open full screen"
            aria-label="Open full screen"
          >
            <Maximize2 />
          </Button>
        </div>
      </div>

      <TabsContent value="request" className="flex-1 m-0 overflow-hidden">
        <ScrollArea className="h-full">
          <div className="p-3 space-y-4">
            <EntryPart
              title="URL"
              aside={
                <>
                  <CopyButton value={url} label="URL" />
                  <span className="ml-auto text-sp-11 text-muted-foreground tabular-nums">
                    Sent at {formatClockTime(entry.timestamp)}
                  </span>
                </>
              }
            >
              <p className="font-mono break-all">{url}</p>
            </EntryPart>
            <StructuredRequestBody request={entry.request} />
            {entry.request.body && (
              <BodyPart value={entry.request.body} height="150px" limit={BODY_LIMIT} />
            )}
            <HeaderPart headers={entry.request.headers as Headers} />
            <RequestCookiePart cookies={requestCookies} />
          </div>
        </ScrollArea>
      </TabsContent>

      <TabsContent value="response" className="flex-1 m-0 overflow-hidden">
        <ScrollArea className="h-full">
          <div className="p-3 space-y-4">
            {entry.response.body && (
              <BodyPart
                value={entry.response.body}
                size={entry.response.size}
                headers={entry.response.headers}
                height="200px"
                limit={BODY_LIMIT}
              />
            )}
            <HeaderPart headers={entry.response.headers} />
            <ResponseCookiePart cookies={responseCookies} />
            {entry.response.time > 0 && (
              <EntryPart title="Timing">
                <TimingBreakdown
                  segments={timingSegments(entry.response, {
                    desktop: isElectron(),
                    https: url.startsWith('https:'),
                  })}
                />
              </EntryPart>
            )}
          </div>
        </ScrollArea>
      </TabsContent>
    </Tabs>
  );
}
