import { classifyMcpOutcome, type McpOutcomeKind } from '@shared/protocol/mcp-result';
import { mcpToolDisplayName } from '@shared/protocol/mcp-tool-descriptor';
import { PanelLeftClose, PanelLeftOpen } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { LogEmpty } from '@/components/shared/messageLog/LogParts';
import { TargetBarIconButton } from '@/components/shared/TargetBarIconButton';
import { Button } from '@/components/ui/button';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Floater, type SubTab, SubTabBar, SubTabPanel, TextField } from '@/components/ui/spatial';
import { McpNotificationsPanel } from '@/features/mcp/components/McpNotificationsPanel';
import { McpTemplatesPanel } from '@/features/mcp/components/McpTemplatesPanel';
import { McpToolHintBadges } from '@/features/mcp/components/McpToolHintBadges';
import type { McpNotificationEntry } from '@/features/mcp/lib/mcpNotifications';
import type { McpInvocationLog } from '@/features/mcp/store/useMcpStore';
import { cn, formatTime } from '@/lib/shared/utils';
import type {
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
  tab: McpDiscoveryTab;
  onTabChange: (tab: McpDiscoveryTab) => void;
  /** Omitted on web (no server→client channel): the Events tab is hidden. */
  events?: McpDiscoveryEvents;
  /** Omitted on web or when the server doesn't advertise `resources.subscribe`. */
  resourceSubscriptions?: McpResourceSubscriptionControls;
  /** Whose lists these are: another connection starts with a fresh filter. */
  connectionId?: string;
  connected?: boolean;
  /** Whether the list beside the form is open. */
  listOpen?: boolean;
  onListOpenChange?: (open: boolean) => void;
  /** What acts on the server as a whole, at the end of the tab row. */
  actions?: ReactNode;
  /** What is chosen in the list: the form that calls it. */
  children?: ReactNode;
}

/**
 * The MCP pane: a tab for each kind of thing the server offers, its list, and
 * the form for what is chosen beside it. Selection stays in the builder.
 */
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
  tab,
  onTabChange,
  events,
  resourceSubscriptions,
  connectionId = '',
  connected = false,
  listOpen = true,
  onListOpenChange,
  actions,
  children,
}: McpDiscoveryPanelProps) {
  const tabs: SubTab<McpDiscoveryTab>[] = [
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
  ];
  // Before the first connect there is nothing to list: the form says what to do.
  const hasList = connected || (tabs.find((t) => t.value === tab)?.count ?? 0) > 0;
  const showList = hasList && listOpen;
  const listLabel = listOpen ? 'Hide list' : 'Show list';
  return (
    <Floater
      radius="panel"
      elevation="float"
      className="@container flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
    >
      <SubTabBar<McpDiscoveryTab>
        tabs={tabs}
        value={tab}
        onChange={(next) => {
          onTabChange(next);
          onListOpenChange?.(true);
        }}
        right={
          <div className="flex flex-wrap items-center justify-end gap-x-1 gap-y-1">
            {actions}
            {hasList && onListOpenChange && (
              <TargetBarIconButton
                onClick={() => onListOpenChange(!listOpen)}
                label={listLabel}
                icon={
                  listOpen ? (
                    <PanelLeftClose className="h-3.5 w-3.5" aria-hidden="true" />
                  ) : (
                    <PanelLeftOpen className="h-3.5 w-3.5" aria-hidden="true" />
                  )
                }
              />
            )}
          </div>
        }
      />
      <div className="flex min-h-0 flex-1 max-sm:flex-col max-sm:overflow-y-auto">
        {showList && (
          <SubTabPanel
            tabKey={`${connectionId}:${tab}`}
            role="region"
            aria-label="Server list"
            className="w-75 max-w-[52%] shrink-0 overflow-hidden border-r border-sp-line max-sm:h-64 max-sm:w-full max-sm:max-w-none max-sm:border-r-0 max-sm:border-b"
          >
            {tab === 'tools' && (
              <ToolList tools={tools} selected={selectedToolName} onSelect={onToolSelect} />
            )}
            {tab === 'resources' && (
              <ResourceList
                resources={resources}
                onRead={onReadResource}
                subscriptions={resourceSubscriptions}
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
              />
            )}
            {tab === 'log' && <LogList log={log} onClear={onClearLog} />}
            {tab === 'events' && events && (
              <McpNotificationsPanel entries={events.entries} onClear={events.onClear} />
            )}
          </SubTabPanel>
        )}
        {/* The list replays its fade per tab; the form keeps what was typed. */}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col max-sm:min-h-72">{children}</div>
      </div>
    </Floater>
  );
}

function ToolList({
  tools,
  selected,
  onSelect,
}: {
  tools: McpToolDescriptor[];
  selected: string | null;
  onSelect: (name: string) => void;
}) {
  const [filter, setFilter] = useState('');
  if (tools.length === 0) {
    return <LogEmpty>This server has no tools</LogEmpty>;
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
          <div className="px-2.5 py-2 text-sp-12 text-sp-muted">No tools match</div>
        )}
        {shown.map((tool) => {
          const isSelected = selected === tool.name;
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
              <div className="font-mono font-semibold text-sp-12 text-sp-text truncate">
                {mcpToolDisplayName(tool)}
              </div>
              {tool.title && tool.title !== tool.name && (
                <div className="mt-0.5 font-mono text-sp-11 text-sp-dim truncate">{tool.name}</div>
              )}
              <McpToolHintBadges tool={tool} destructiveOnly className="mt-1" />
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
}: {
  resources: McpResourceDescriptor[];
  onRead: (uri: string) => Promise<void>;
  subscriptions: McpResourceSubscriptionControls | undefined;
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
    return <LogEmpty>This server has no resources</LogEmpty>;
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
                className="shrink-0"
              >
                Read
              </Button>
            </div>
            {resource.description && (
              <p className="text-sp-11-5 text-sp-muted line-clamp-2">{resource.description}</p>
            )}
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
  return (
    <Button
      size="sm"
      variant={subscribed ? 'secondary' : 'ghost'}
      onClick={() => void onToggle(uri, !subscribed)}
      loading={busy}
      aria-pressed={subscribed}
      aria-label={subscribed ? `Unsubscribe from ${uri}` : `Subscribe to ${uri}`}
      title={subscribed ? 'Stop receiving updates' : 'Show an event when this resource changes'}
      className="shrink-0"
    >
      {subscribed ? 'Unsubscribe' : 'Subscribe'}
    </Button>
  );
}

function PromptList({
  prompts,
  selected,
  onSelect,
}: {
  prompts: McpPromptDescriptor[];
  selected: string | null;
  onSelect: (name: string) => void;
}) {
  if (prompts.length === 0) {
    return <LogEmpty>This server has no prompts</LogEmpty>;
  }
  return (
    <ScrollArea fitWidth className="h-full">
      <div className="p-2 space-y-1">
        {prompts.map((prompt) => {
          const isSelected = selected === prompt.name;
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
              <div className="font-mono font-semibold text-sp-12 text-sp-text truncate">
                {prompt.name}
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

/** Outcome words of a logged call; a call that worked says nothing. */
const FAILURE_LABEL: Record<McpOutcomeKind, string | null> = {
  ok: null,
  'tool-error': 'Tool error',
  'protocol-error': 'Failed',
};

function LogList({ log, onClear }: { log: McpInvocationLog[]; onClear: () => void }) {
  if (log.length === 0) return <LogEmpty>No calls yet</LogEmpty>;
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 justify-end px-2 pt-1">
        <Button size="sm" variant="ghost" onClick={onClear}>
          Clear log
        </Button>
      </div>
      <ScrollArea fitWidth className="min-h-0 flex-1">
        <div className="space-y-1 p-2">
          {log.map((entry) => {
            const cancelled = entry.cancelled === true;
            const failure = cancelled ? 'Cancelled' : FAILURE_LABEL[classifyMcpOutcome(entry)];
            return (
              <div key={entry.id} className="rounded-sp-btn bg-sp-surface-lo px-2.5 py-1.5">
                <div className="flex items-center justify-between gap-2">
                  <code className="truncate font-mono text-sp-11-5 text-sp-text">
                    {entry.method}
                  </code>
                  <span className="shrink-0 font-mono text-sp-11 text-sp-muted tabular-nums">
                    {formatTime(entry.durationMs)}
                  </span>
                </div>
                {failure && (
                  <div className={cn('text-sp-11', cancelled ? 'text-warning' : 'text-danger')}>
                    {failure}
                  </div>
                )}
                {entry.warning && (
                  <div className="text-sp-11 break-words text-warning">{entry.warning}</div>
                )}
              </div>
            );
          })}
        </div>
      </ScrollArea>
    </div>
  );
}
