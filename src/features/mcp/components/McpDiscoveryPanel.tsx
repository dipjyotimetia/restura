import { classifyMcpOutcome } from '@shared/protocol/mcp-result';
import { mcpToolDisplayName } from '@shared/protocol/mcp-tool-descriptor';
import { BellOff, BellRing, PanelLeftClose, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { LogEmpty } from '@/components/shared/messageLog/LogParts';
import { Button } from '@/components/ui/button';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Floater, SubTabBar, SubTabPanel, TextField } from '@/components/ui/spatial';
import { McpNotificationsPanel } from '@/features/mcp/components/McpNotificationsPanel';
import { McpTemplatesPanel } from '@/features/mcp/components/McpTemplatesPanel';
import { McpToolHintBadges } from '@/features/mcp/components/McpToolHintBadges';
import type { McpNotificationEntry } from '@/features/mcp/lib/mcpNotifications';
import type { McpInvocationLog } from '@/features/mcp/store/useMcpStore';
import { cn } from '@/lib/shared/utils';
import type {
  McpJsonSchema,
  McpPromptDescriptor,
  McpResourceDescriptor,
  McpResourceTemplateDescriptor,
  McpToolDescriptor,
} from '@/types';

export type McpDiscoveryTab = 'tools' | 'resources' | 'templates' | 'prompts' | 'log' | 'events';

/** Desktop-only: server→client notifications pane (#858). */
export interface McpDiscoveryEvents {
  entries: McpNotificationEntry[];
  onClear: () => void;
}

/** Desktop-only: per-resource Subscribe/Unsubscribe toggle (#872). */
export interface McpResourceSubscriptionControls {
  subscribed: string[];
  onToggle: (uri: string, subscribe: boolean) => Promise<void>;
}

interface McpDiscoveryPanelProps {
  tools: McpToolDescriptor[];
  resources: McpResourceDescriptor[];
  /** Present only when the server advertises `resources`; hides the Templates tab otherwise. */
  templates?: McpResourceTemplateDescriptor[] | undefined;
  selectedTemplateUri?: string | null | undefined;
  onTemplateSelect?: ((uriTemplate: string) => void) | undefined;
  prompts: McpPromptDescriptor[];
  log: McpInvocationLog[];
  selectedToolName: string | null;
  selectedPromptName: string | null;
  onToolSelect: (name: string) => void;
  onPromptSelect: (name: string) => void;
  onReadResource: (uri: string) => Promise<void>;
  onClearLog: () => void;
  onHide: () => void;
  tab: McpDiscoveryTab;
  onTabChange: (tab: McpDiscoveryTab) => void;
  /** Omitted on web (no server→client channel): the Events tab is hidden. */
  events?: McpDiscoveryEvents;
  /** Omitted on web or when the server doesn't advertise `resources.subscribe`. */
  resourceSubscriptions?: McpResourceSubscriptionControls;
  /** Whether a server is connected; picks the empty-state wording. */
  connected?: boolean;
}

/** Empty list copy: "connect first" vs "this server has none". */
function emptyHint(connected: boolean, noun: string): string {
  return connected ? `This server exposes no ${noun}.` : `Connect to a server to list ${noun}.`;
}

/** MCP capability browser. Selection stays in the builder so the invoke form remains visible beside it. */
export function McpDiscoveryPanel({
  tools,
  resources,
  templates,
  selectedTemplateUri,
  onTemplateSelect,
  prompts,
  log,
  selectedToolName,
  selectedPromptName,
  onToolSelect,
  onPromptSelect,
  onReadResource,
  onClearLog,
  onHide,
  tab,
  onTabChange,
  events,
  resourceSubscriptions,
  connected = false,
}: McpDiscoveryPanelProps) {
  return (
    <Floater
      radius="panel"
      elevation="float"
      className="w-75 max-w-[52%] max-sm:w-full max-sm:max-w-none max-sm:h-64 shrink-0 flex flex-col overflow-hidden min-h-0"
    >
      <div className="flex shrink-0 items-center border-b border-sp-line pr-2">
        <SubTabBar<McpDiscoveryTab>
          tabs={[
            { value: 'tools', label: 'Tools', count: tools.length },
            { value: 'resources', label: 'Resources', count: resources.length },
            ...(templates
              ? [{ value: 'templates' as const, label: 'Templates', count: templates.length }]
              : []),
            { value: 'prompts', label: 'Prompts', count: prompts.length },
            { value: 'log', label: 'Log', count: log.length },
            ...(events
              ? [{ value: 'events' as const, label: 'Events', count: events.entries.length }]
              : []),
          ]}
          value={tab}
          onChange={onTabChange}
          className="min-w-0 flex-1 border-b-0"
        />
        <button
          type="button"
          onClick={onHide}
          aria-label="Hide catalog"
          title="Hide catalog"
          className="flex shrink-0 items-center justify-center h-7 w-7 rounded-sp-btn text-sp-muted hover:text-sp-text hover:bg-sp-hover transition-colors"
        >
          <PanelLeftClose className="h-3.5 w-3.5" />
        </button>
      </div>
      <SubTabPanel tabKey={tab} className="flex-1 min-h-0 overflow-hidden">
        {tab === 'tools' && (
          <ToolList
            tools={tools}
            selected={selectedToolName}
            onSelect={onToolSelect}
            connected={connected}
          />
        )}
        {tab === 'resources' && (
          <ResourceList
            resources={resources}
            onRead={onReadResource}
            subscriptions={resourceSubscriptions}
            connected={connected}
          />
        )}
        {tab === 'templates' && (
          <McpTemplatesPanel
            templates={templates ?? []}
            selected={selectedTemplateUri ?? null}
            onSelect={(uri) => onTemplateSelect?.(uri)}
          />
        )}
        {tab === 'prompts' && (
          <PromptList
            prompts={prompts}
            selected={selectedPromptName}
            onSelect={onPromptSelect}
            connected={connected}
          />
        )}
        {tab === 'log' && <LogList log={log} onClear={onClearLog} />}
        {tab === 'events' && events && (
          <McpNotificationsPanel entries={events.entries} onClear={events.onClear} />
        )}
      </SubTabPanel>
    </Floater>
  );
}

function countArgs(schema: McpJsonSchema | undefined): number {
  return schema?.properties ? Object.keys(schema.properties).length : 0;
}

function ToolList({
  tools,
  selected,
  onSelect,
  connected,
}: {
  tools: McpToolDescriptor[];
  selected: string | null;
  onSelect: (name: string) => void;
  connected: boolean;
}) {
  const [filter, setFilter] = useState('');
  if (tools.length === 0) {
    return <EmptyState title="No tools" hint={emptyHint(connected, 'tools')} />;
  }
  const query = filter.trim().toLowerCase();
  const shown = tools.filter((tool) =>
    [tool.name, tool.title, tool.description].some((text) => text?.toLowerCase().includes(query))
  );
  return (
    <ScrollArea fitWidth className="h-full">
      <div className="p-2 space-y-1">
        {(tools.length > 10 || filter !== '') && (
          <TextField
            size="sm"
            type="search"
            aria-label="Filter tools"
            placeholder="Filter tools"
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
            className="w-full"
          />
        )}
        {shown.length === 0 && (
          <div className="px-2.5 py-2 text-sp-12 text-sp-muted">No tools match.</div>
        )}
        {shown.map((tool) => {
          const isSelected = selected === tool.name;
          const argCount = countArgs(tool.inputSchema);
          return (
            <button
              key={tool.name}
              type="button"
              onClick={() => onSelect(tool.name)}
              className={cn(
                'w-full text-left rounded-sp-btn px-2.5 py-2 transition-colors group',
                isSelected ? 'bg-sp-active' : 'hover:bg-sp-hover'
              )}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 min-w-0">
                  <span className="font-mono font-semibold text-sp-12 text-sp-text truncate">
                    {mcpToolDisplayName(tool)}
                  </span>
                </div>
                <span className="sp-label shrink-0">
                  {argCount} {argCount === 1 ? 'arg' : 'args'}
                </span>
              </div>
              {tool.title && tool.title !== tool.name && (
                <div className="mt-0.5 font-mono text-sp-11 text-sp-dim truncate">{tool.name}</div>
              )}
              <McpToolHintBadges tool={tool} className="mt-1" />
              {tool.description && (
                <div className="mt-1 text-sp-11-5 text-sp-muted line-clamp-2">
                  {tool.description}
                </div>
              )}
            </button>
          );
        })}
      </div>
    </ScrollArea>
  );
}

function ResourceList({
  resources,
  onRead,
  subscriptions,
  connected,
}: {
  resources: McpResourceDescriptor[];
  onRead: (uri: string) => Promise<void>;
  subscriptions: McpResourceSubscriptionControls | undefined;
  connected: boolean;
}) {
  const [reading, setReading] = useState<string | null>(null);
  const [toggling, setToggling] = useState<string | null>(null);
  const handleToggle = async (uri: string, subscribe: boolean) => {
    if (!subscriptions) return;
    setToggling(uri);
    try {
      await subscriptions.onToggle(uri, subscribe);
    } finally {
      setToggling(null);
    }
  };
  const handleRead = async (uri: string) => {
    setReading(uri);
    try {
      await onRead(uri);
    } finally {
      setReading(null);
    }
  };

  if (resources.length === 0) {
    return <EmptyState title="No resources" hint={emptyHint(connected, 'resources')} />;
  }
  return (
    <ScrollArea fitWidth className="h-full">
      <div className="p-2 space-y-1">
        {resources.map((resource) => (
          <div key={resource.uri} className="rounded-sp-btn bg-sp-surface-lo p-2.5 space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0 flex-1">
                <div className="font-mono font-semibold text-sp-12 text-sp-text truncate">
                  {resource.name}
                </div>
                <div className="text-sp-11 font-mono text-sp-dim truncate">{resource.uri}</div>
              </div>
              {subscriptions && (
                <SubscribeToggle
                  uri={resource.uri}
                  subscribed={subscriptions.subscribed.includes(resource.uri)}
                  busy={toggling === resource.uri}
                  onToggle={handleToggle}
                />
              )}
              <Button
                size="sm"
                variant="outline"
                onClick={() => handleRead(resource.uri)}
                loading={reading === resource.uri}
                className="h-6 px-2 text-sp-11 rounded-sp-btn shrink-0"
              >
                Read
              </Button>
            </div>
            {resource.description && (
              <p className="text-sp-11-5 text-sp-muted line-clamp-2">{resource.description}</p>
            )}
            {resource.mimeType && <span className="sp-label inline-flex">{resource.mimeType}</span>}
          </div>
        ))}
      </div>
    </ScrollArea>
  );
}

function SubscribeToggle({
  uri,
  subscribed,
  busy,
  onToggle,
}: {
  uri: string;
  subscribed: boolean;
  busy: boolean;
  onToggle: (uri: string, subscribe: boolean) => Promise<void>;
}) {
  const Icon = subscribed ? BellOff : BellRing;
  return (
    <Button
      size="sm"
      variant={subscribed ? 'secondary' : 'ghost'}
      onClick={() => void onToggle(uri, !subscribed)}
      loading={busy}
      aria-pressed={subscribed}
      aria-label={subscribed ? `Unsubscribe from ${uri}` : `Subscribe to ${uri}`}
      title={subscribed ? 'Stop receiving updates' : 'Receive resources/updated notifications'}
      className="h-6 px-2 text-sp-11 rounded-sp-btn shrink-0"
    >
      <Icon className="h-3 w-3" />
      {subscribed ? 'Unsubscribe' : 'Subscribe'}
    </Button>
  );
}

function PromptList({
  prompts,
  selected,
  onSelect,
  connected,
}: {
  prompts: McpPromptDescriptor[];
  selected: string | null;
  onSelect: (name: string) => void;
  connected: boolean;
}) {
  if (prompts.length === 0) {
    return <EmptyState title="No prompts" hint={emptyHint(connected, 'prompts')} />;
  }
  return (
    <ScrollArea fitWidth className="h-full">
      <div className="p-2 space-y-1">
        {prompts.map((prompt) => {
          const isSelected = selected === prompt.name;
          const argCount = prompt.arguments?.length ?? 0;
          return (
            <button
              key={prompt.name}
              type="button"
              onClick={() => onSelect(prompt.name)}
              className={cn(
                'w-full text-left rounded-sp-btn px-2.5 py-2 transition-colors',
                isSelected ? 'bg-sp-active' : 'hover:bg-sp-hover'
              )}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 min-w-0">
                  <span className="font-mono font-semibold text-sp-12 text-sp-text truncate">
                    {prompt.name}
                  </span>
                </div>
                <span className="sp-label shrink-0">
                  {argCount} {argCount === 1 ? 'arg' : 'args'}
                </span>
              </div>
              {prompt.description && (
                <div className="mt-1 text-sp-11-5 text-sp-muted line-clamp-2">
                  {prompt.description}
                </div>
              )}
            </button>
          );
        })}
      </div>
    </ScrollArea>
  );
}

function LogList({ log, onClear }: { log: McpInvocationLog[]; onClear: () => void }) {
  return (
    <div className="flex flex-col h-full min-h-0">
      <div className="flex items-center justify-between px-3 h-9 border-b border-sp-line shrink-0">
        <span className="sp-label">{log.length} CALLS</span>
        <button
          type="button"
          onClick={onClear}
          disabled={log.length === 0}
          className="inline-flex items-center gap-1 text-sp-11 text-sp-muted hover:text-sp-text disabled:opacity-50"
        >
          <Trash2 className="h-3 w-3" /> Clear
        </button>
      </div>
      {log.length === 0 ? (
        <EmptyState title="No calls yet" hint="Invoke a tool or resource to see calls." />
      ) : (
        <ScrollArea fitWidth className="flex-1 min-h-0">
          <div className="p-2 space-y-1">
            {log.map((entry) => {
              const kind = classifyMcpOutcome(entry);
              const ok = kind === 'ok';
              const cancelled = entry.cancelled === true;
              return (
                <div key={entry.id} className="rounded-sp-btn bg-sp-surface-lo px-2.5 py-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <code className="font-mono text-sp-11-5 text-sp-text truncate">
                      {entry.method}
                    </code>
                    <span
                      className="font-mono text-sp-10 font-bold shrink-0"
                      style={{
                        color: cancelled
                          ? 'var(--color-warning)'
                          : ok
                            ? 'var(--color-success)'
                            : 'var(--color-danger)',
                      }}
                    >
                      {cancelled
                        ? 'CANCELLED'
                        : kind === 'ok'
                          ? 'OK'
                          : kind === 'tool-error'
                            ? 'TOOL ERR'
                            : 'ERR'}
                    </span>
                  </div>
                  {entry.warning && (
                    <div
                      className="mt-0.5 text-sp-11 font-mono break-words"
                      style={{ color: 'var(--color-warning)' }}
                    >
                      {entry.warning}
                    </div>
                  )}
                  <div className="flex items-center justify-between gap-2 mt-0.5">
                    <span className="text-sp-10 text-sp-dim font-mono tabular-nums">
                      {new Date(entry.timestamp).toLocaleTimeString()}
                    </span>
                    <span className="text-sp-10 text-sp-dim font-mono tabular-nums">
                      {entry.durationMs.toFixed(0)}ms
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        </ScrollArea>
      )}
    </div>
  );
}

function EmptyState({ title, hint }: { title: string; hint?: string }) {
  return (
    <LogEmpty>
      {title}
      {hint && <span className="mt-1 block text-sp-11-5 text-sp-dim">{hint}</span>}
    </LogEmpty>
  );
}
