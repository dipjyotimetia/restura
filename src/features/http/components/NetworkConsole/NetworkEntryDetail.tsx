'use client';

import {
  Check,
  Clock,
  Code2,
  Cookie as CookieIcon,
  Copy,
  ExternalLink,
  FileText,
  GitCompare,
  Maximize2,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { toast } from 'sonner';
import { TimingBreakdown } from '@/components/shared/TimingBreakdown';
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
import { ScrollArea } from '@/components/ui/scroll-area';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { type CodeGeneratorType, codeGenerators } from '@/lib/shared/codeGenerators';
import {
  detectLanguage,
  formatBytes,
  formatClockTime,
  getStatusTextColor,
  httpLikeStatus,
} from '@/lib/shared/console-format';
import { parseRequestCookies, parseResponseCookies } from '@/lib/shared/cookie-parser';
import { lazyComponent } from '@/lib/shared/lazyComponent';
import { isElectron } from '@/lib/shared/platform';
import { timingSegments } from '@/lib/shared/responseTimingSegments';
import { cn } from '@/lib/shared/utils';
import type { ConsoleEntry } from '@/store/useConsoleStore';
import { getConsoleEntryActions } from '@/store/useConsoleStore';
import { StructuredRequestBody } from './EntryDetailParts';

const CodeEditor = lazyComponent(
  () => import('@/components/shared/CodeEditor'),
  <div className="h-[150px] bg-sp-surface-lo rounded-sp-card animate-pulse" />
);

const formatHeadersForCopy = (headers: Record<string, string | string[]>) =>
  Object.entries(headers)
    .map(([key, value]) => `${key}: ${Array.isArray(value) ? value.join(', ') : value}`)
    .join('\n');

function CopyButton({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      toast.success(`${label} copied to clipboard`);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error('Failed to copy');
    }
  };

  return (
    <Button
      variant="ghost"
      size="icon"
      className="h-5 w-5 opacity-0 pointer-coarse:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity"
      onClick={handleCopy}
      aria-label={`Copy ${label}`}
    >
      {copied ? <Check className="h-3 w-3 text-success" /> : <Copy className="h-3 w-3" />}
    </Button>
  );
}

interface NetworkEntryDetailProps {
  compareCount: number;
  entry: ConsoleEntry | undefined;
  onCompare: () => void;
  onCopyAsCode: (generator: CodeGeneratorType) => void;
  onCopyCurl: () => void;
  onExpand: () => void;
  onOpenSafeDraft: () => void;
}

export default function NetworkEntryDetail({
  compareCount,
  entry,
  onCompare,
  onCopyAsCode,
  onCopyCurl,
  onExpand,
  onOpenSafeDraft,
}: NetworkEntryDetailProps) {
  const selectedStatus = entry ? httpLikeStatus(entry.protocol, entry.response.status) : 0;
  const requestCookies = useMemo(
    () =>
      entry ? parseRequestCookies(entry.request.headers as Record<string, string | string[]>) : [],
    [entry]
  );
  const responseCookies = useMemo(
    () => (entry ? parseResponseCookies(entry.response) : []),
    [entry]
  );

  const compareButton = compareCount === 2 && (
    <Button
      variant="outline"
      size="sm"
      className="h-7 px-2 text-sp-11"
      onClick={() => onCompare()}
      title="Compare the two selected entries"
    >
      <GitCompare className="h-3 w-3" />
      Compare ({compareCount})
    </Button>
  );

  if (!entry) {
    return (
      <div className="flex flex-col items-center justify-center h-full text-muted-foreground">
        <FileText className="h-5 w-5 mb-2 text-sp-dim" />
        <p className="mb-2 text-xs">Select a request to view details</p>
        {compareButton}
      </div>
    );
  }
  const actions = getConsoleEntryActions(entry);

  return (
    <Tabs defaultValue="response" className="h-full flex flex-col">
      <div className="px-3 max-sm:px-2 py-1.5 border-b border-sp-line flex flex-wrap items-center justify-between gap-2">
        <TabsList className="h-8 rounded-sp-btn p-0.5">
          <TabsTrigger value="request" className="text-xs rounded-sp-chip">
            <FileText className="h-3 w-3" />
            Request
          </TabsTrigger>
          <TabsTrigger value="response" className="text-xs rounded-sp-chip">
            <FileText className="h-3 w-3" />
            Response
          </TabsTrigger>
        </TabsList>
        <div className="flex items-center gap-1">
          {compareButton}
          {actions.openNativeDraft && (
            <Button
              variant="ghost"
              size="sm"
              className="h-7 px-2 text-sp-11"
              onClick={onOpenSafeDraft}
              title="Open a copy in a new tab. Credentials are left out and nothing is sent."
            >
              <ExternalLink className="h-3 w-3" />
              Open safe draft
            </Button>
          )}
          {actions.copyCode && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-7 px-2 text-sp-11"
                  title="Copy request as code"
                >
                  <Code2 className="h-3 w-3" />
                  Copy as
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-48">
                <DropdownMenuLabel className="text-sp-11">Copy request as</DropdownMenuLabel>
                <DropdownMenuSeparator />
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
            size="icon"
            className="h-7 w-7"
            onClick={() => onExpand()}
            title="Expand entry to a full-screen view"
            aria-label="Expand entry"
          >
            <Maximize2 className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>

      {/* At-a-glance summary — visible on both Request and Response tabs. */}
      <div className="flex items-center gap-3 px-3 py-1.5 border-b border-border/60 text-sp-11 font-mono">
        <Badge
          variant="outline"
          className={cn(
            'min-w-0 text-sp-11 px-1.5 py-0 border-current/30',
            getStatusTextColor(selectedStatus)
          )}
        >
          {selectedStatus || 'ERR'} {entry.response.statusText}
        </Badge>
        <span className="flex shrink-0 items-center gap-1 text-muted-foreground tabular-nums">
          <Clock className="h-3 w-3" />
          {entry.response.time}ms
        </span>
        {entry.requestSize != null && (
          <span className="shrink-0 text-muted-foreground tabular-nums" title="Request size">
            ↑ {formatBytes(entry.requestSize)}
          </span>
        )}
        <span className="shrink-0 text-muted-foreground tabular-nums" title="Response size">
          ↓ {formatBytes(entry.response.size)}
        </span>
        {entry.bodyTruncated && (
          <Badge
            variant="outline"
            className="text-sp-11 px-1 py-0 bg-warning/10 text-warning border-warning/30"
            title="Body exceeded the live capture limit and was cut at capture time"
          >
            body truncated
          </Badge>
        )}
      </div>

      <TabsContent value="request" className="flex-1 m-0 overflow-hidden">
        <ScrollArea className="h-full">
          <div className="p-3 space-y-3">
            {/* General info */}
            <div className="space-y-1.5">
              <h4 className="text-xs font-semibold text-muted-foreground">General</h4>
              <div className="bg-sp-surface-lo rounded-sp-card p-3 space-y-2 text-xs">
                <div className="flex justify-between items-center group">
                  <span className="text-muted-foreground">URL</span>
                  <div className="flex items-center gap-1 ml-4">
                    <span className="font-mono text-foreground break-all text-right">
                      {entry.resolvedUrl ?? entry.request.url}
                    </span>
                    <CopyButton value={entry.resolvedUrl ?? entry.request.url} label="URL" />
                  </div>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Method</span>
                  <span className="font-semibold">{entry.request.method}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Timestamp</span>
                  <span>{formatClockTime(entry.timestamp)}</span>
                </div>
              </div>
            </div>

            <StructuredRequestBody request={entry.request} />
            {/* Request body */}
            {entry.request.body && (
              <div className="space-y-2">
                <h4 className="text-xs font-semibold text-muted-foreground">Request Body</h4>
                <div className="rounded-sp-card overflow-hidden border border-border">
                  <CodeEditor
                    value={entry.request.body}
                    language={detectLanguage(entry.request.body)}
                    readOnly={true}
                    height="150px"
                    showCopyButton={true}
                    minimap={false}
                  />
                </div>
              </div>
            )}

            {/* Request headers */}
            <div className="space-y-2">
              <div className="flex items-center justify-between group">
                <h4 className="text-xs font-semibold text-muted-foreground">
                  Request Headers
                  <Badge variant="secondary" className="ml-2 text-sp-11">
                    {Object.keys(entry.request.headers).length}
                  </Badge>
                </h4>
                {Object.keys(entry.request.headers).length > 0 && (
                  <CopyButton value={formatHeadersForCopy(entry.request.headers)} label="Headers" />
                )}
              </div>
              <div className="bg-sp-surface-lo rounded-sp-card p-3 space-y-1.5 text-xs font-mono">
                {Object.entries(entry.request.headers).length > 0 ? (
                  Object.entries(entry.request.headers).map(([key, value]) => (
                    <div key={key} className="flex">
                      <span className="text-sp-accent font-medium min-w-[120px]">{key}:</span>
                      <span className="text-sp-muted break-all ml-2">{value}</span>
                    </div>
                  ))
                ) : (
                  <span className="text-muted-foreground">No headers</span>
                )}
              </div>
            </div>

            {/* Cookies sent — parsed from the Cookie request header. */}
            {requestCookies.length > 0 && (
              <div className="space-y-2">
                <h4 className="text-xs font-semibold text-muted-foreground flex items-center gap-1">
                  <CookieIcon className="h-3 w-3" />
                  Cookies
                  <Badge variant="secondary" className="ml-1 text-sp-11">
                    {requestCookies.length}
                  </Badge>
                </h4>
                <div className="bg-sp-surface-lo rounded-sp-card p-3 space-y-1.5 text-xs font-mono">
                  {requestCookies.map((c) => (
                    <div key={c.name} className="flex">
                      <span className="text-sp-accent font-medium min-w-[120px]">{c.name}</span>
                      <span className="text-sp-muted break-all ml-2">{c.value}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </ScrollArea>
      </TabsContent>

      <TabsContent value="response" className="flex-1 m-0 overflow-hidden">
        <ScrollArea className="h-full">
          <div className="p-3 space-y-3">
            {/* Response body preview */}
            {entry.response.body && (
              <div className="space-y-2">
                <h4 className="text-xs font-semibold text-muted-foreground">Response Body</h4>
                <div className="rounded-sp-card overflow-hidden border border-border">
                  <CodeEditor
                    value={entry.response.body.substring(0, 10000)}
                    language={detectLanguage(entry.response.body, entry.response.headers)}
                    readOnly={true}
                    height="200px"
                    showCopyButton={true}
                    minimap={false}
                  />
                </div>
                {entry.response.body.length > 10000 && (
                  <p className="text-xs text-muted-foreground">
                    Showing first 10KB of {formatBytes(entry.response.body.length)}
                  </p>
                )}
              </div>
            )}

            {/* Response headers */}
            <div className="space-y-2">
              <div className="flex items-center justify-between group">
                <h4 className="text-xs font-semibold text-muted-foreground">
                  Response Headers
                  <Badge variant="secondary" className="ml-2 text-sp-11">
                    {Object.keys(entry.response.headers).length}
                  </Badge>
                </h4>
                {Object.keys(entry.response.headers).length > 0 && (
                  <CopyButton
                    value={formatHeadersForCopy(entry.response.headers)}
                    label="Headers"
                  />
                )}
              </div>
              <div className="bg-sp-surface-lo rounded-sp-card p-3 space-y-1.5 text-xs font-mono">
                {Object.entries(entry.response.headers).length > 0 ? (
                  Object.entries(entry.response.headers).map(([key, value]) => (
                    <div key={key} className="flex">
                      <span className="text-sp-accent font-medium min-w-[120px]">{key}:</span>
                      <span className="text-sp-muted break-all ml-2">
                        {Array.isArray(value) ? value.join(', ') : value}
                      </span>
                    </div>
                  ))
                ) : (
                  <span className="text-muted-foreground">No headers</span>
                )}
              </div>
            </div>

            {/* Cookies set — parsed from response Set-Cookie. */}
            {responseCookies.length > 0 && (
              <div className="space-y-2">
                <h4 className="text-xs font-semibold text-muted-foreground flex items-center gap-1">
                  <CookieIcon className="h-3 w-3" />
                  Set-Cookie
                  <Badge variant="secondary" className="ml-1 text-sp-11">
                    {responseCookies.length}
                  </Badge>
                </h4>
                <div className="bg-sp-surface-lo rounded-sp-card p-3 space-y-2 text-xs font-mono">
                  {responseCookies.map((c, i) => (
                    <div key={`${c.name}-${i}`} className="space-y-0.5">
                      <div className="flex">
                        <span className="text-sp-accent font-medium min-w-[120px]">{c.name}</span>
                        <span className="text-sp-muted break-all ml-2">{c.value}</span>
                      </div>
                      {/* Attributes — only render when something was actually parsed,
                                so the panel stays compact for typical cookies. */}
                      <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-sp-11 text-muted-foreground pl-[120px] ml-2">
                        {c.domain && (
                          <span>
                            Domain: <span className="text-sp-muted">{c.domain}</span>
                          </span>
                        )}
                        {c.path && (
                          <span>
                            Path: <span className="text-sp-muted">{c.path}</span>
                          </span>
                        )}
                        {c.expires && (
                          <span>
                            Expires: <span className="text-sp-muted">{c.expires}</span>
                          </span>
                        )}
                        {c.maxAge !== undefined && (
                          <span>
                            Max-Age: <span className="text-sp-muted">{c.maxAge}</span>
                          </span>
                        )}
                        {c.sameSite && (
                          <span>
                            SameSite: <span className="text-sp-muted">{c.sameSite}</span>
                          </span>
                        )}
                        {c.httpOnly && <span className="text-warning">HttpOnly</span>}
                        {c.secure && <span className="text-success">Secure</span>}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {entry.response.time > 0 && (
              <TimingBreakdown
                segments={timingSegments(entry.response, {
                  desktop: isElectron(),
                  https: (entry.resolvedUrl ?? entry.request.url).startsWith('https:'),
                })}
                total={entry.response.time}
              />
            )}
          </div>
        </ScrollArea>
      </TabsContent>
    </Tabs>
  );
}
