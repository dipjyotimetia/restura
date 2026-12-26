import { isMcpOAuthFlow, resolveMcpEffectiveAuth } from '@shared/protocol/mcp-auth';
import { Code2, Play, RefreshCw } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { KeyValueTable } from '@/components/shared/KeyValueTable';
import { TargetBarIconButton } from '@/components/shared/TargetBarIconButton';
import { TargetBarPortal } from '@/components/shared/TargetBarSlot';
import {
  UnresolvedVariablesChip,
  useUnresolvedVariables,
} from '@/components/shared/UnresolvedVariablesChip';
import { VariableUrlInput } from '@/components/shared/VariableUrlInput';
import { Button } from '@/components/ui/button';
import { Floater, Segmented, type SubTab, SubTabBar, VariableText } from '@/components/ui/spatial';
import { CountToggle } from '@/components/ui/spatial/CountToggle';
import { PrimaryAction } from '@/components/ui/spatial/PrimaryAction';
import { useInheritedAuth } from '@/features/auth/components/InheritedAuthHint';
import { McpAuthPanel } from '@/features/mcp/components/McpAuthPanel';
import { McpImportDialog } from '@/features/mcp/components/McpImportDialog';
import {
  EMPTY_STDIO_CONFIG,
  McpStderrPanel,
  McpStdioFields,
} from '@/features/mcp/components/McpStdioFields';
import { MCP_STDIO_WEB_ERROR } from '@/features/mcp/lib/mcpStdioLaunch';
import type { McpConnection } from '@/features/mcp/store/useMcpStore';
import { isCapableHere } from '@/lib/shared/capabilities';
import { isElectron } from '@/lib/shared/platform';
import { cn } from '@/lib/shared/utils';
import type { AuthConfig, KeyValue, McpStdioConfig, McpTransportType } from '@/types';

interface McpConnectionPanelProps {
  connection: McpConnection;
  showCatalog: boolean;
  onToggleCatalog: () => void;
  onUrlChange: (url: string) => void;
  onTransportChange: (transport: McpTransportType) => void;
  onHeadersChange: (headers: KeyValue[]) => void;
  /** stdio launch config (desktop only); undefined until first edited. */
  stdio?: McpStdioConfig | undefined;
  onStdioChange?: (stdio: McpStdioConfig) => void;
  onClearStderr?: () => void;
  /** The tab's MCP request id (drives folder/collection auth inheritance). */
  requestId: string;
  auth: AuthConfig;
  onAuthChange: (auth: AuthConfig) => void;
  onConnect: () => Promise<void>;
  onDisconnect: () => Promise<void>;
  onRefresh: () => Promise<void>;
  /** Open the era/conformance report (#911). */
  onConformance?: () => void;
  /** Open the "Generate code" dialog (cURL / TypeScript SDK). */
  onCode?: () => void;
  /** The connection's roots and their editor; omitted where roots don't exist (web). */
  roots?: { count: number; editor: ReactNode };
  /** Actions on the live session (ping, log level), shown while connected. */
  sessionActions?: ReactNode;
  /** A server prompt is open: keep this panel's own dialog out of its way. */
  prompting?: boolean;
}

type McpOptionsTab = 'headers' | 'launch' | 'auth' | 'roots';

interface TransportOption {
  value: McpTransportType;
  label: string;
  title?: string;
  disabled?: boolean;
}

const remoteTransportOptions: TransportOption[] = [
  { value: 'streamable-http', label: 'Streamable HTTP' },
  { value: 'http-sse', label: 'HTTP + SSE', title: 'For older servers only' },
];
const stdioTransportOption: TransportOption = { value: 'stdio', label: 'stdio' };

const DESKTOP_TRANSPORT_TITLE = 'This transport needs the Restura desktop app.';

/**
 * Desktop offers every transport. The web client can only speak Streamable
 * HTTP (stdio spawns a local process, and it rejects the legacy HTTP + SSE at
 * connect), so another one is listed there only when the request was saved with
 * it: disabled, with the reason.
 */
export function mcpTransportOptions(
  desktop: boolean,
  current: McpTransportType = 'streamable-http'
): TransportOption[] {
  const all = [...remoteTransportOptions, stdioTransportOption];
  const available = (value: McpTransportType) =>
    value === 'stdio' ? isCapableHere('mcp.stdio', desktop) : desktop || value !== 'http-sse';
  return all
    .filter(({ value }) => available(value) || value === current)
    .map((option) =>
      available(option.value)
        ? option
        : { ...option, disabled: true, title: DESKTOP_TRANSPORT_TITLE }
    );
}

/** Connection configuration and lifecycle controls. The request builder owns the client instance. */
export function McpConnectionPanel({
  connection,
  showCatalog,
  onToggleCatalog,
  onUrlChange,
  onTransportChange,
  onHeadersChange,
  stdio,
  onStdioChange,
  onClearStderr,
  requestId,
  auth,
  onAuthChange,
  onConnect,
  onDisconnect,
  onRefresh,
  onConformance,
  onCode,
  roots,
  sessionActions,
  prompting = false,
}: McpConnectionPanelProps) {
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [selectedOption, setSelectedOption] = useState<McpOptionsTab>('headers');
  const isConnected = connection.status === 'connected';
  const isBusy = connection.status === 'connecting';
  const isError = connection.status === 'error';
  const desktop = isElectron();
  const isStdio = connection.transport === 'stdio';
  const stdioConfig = stdio ?? EMPTY_STDIO_CONFIG;
  const updateStdio = (next: McpStdioConfig) => onStdioChange?.(next);
  const unresolvedVariables = useUnresolvedVariables(
    isStdio
      ? [stdioConfig.command]
      : [
          connection.url,
          ...connection.headers.filter((h) => h.enabled).flatMap((h) => [h.key, h.value]),
        ]
  );
  const canConnect = isStdio
    ? desktop && stdioConfig.command.trim() !== ''
    : connection.url.trim() !== '';

  const transports = mcpTransportOptions(desktop, connection.transport);
  const headerCount = connection.headers.filter((h) => h.enabled && h.key).length;
  // An inherited auth still goes out with the connection, unless MCP can't carry it.
  const inheritedAuth = useInheritedAuth({ id: requestId, auth });
  const sentAuth = resolveMcpEffectiveAuth(auth, inheritedAuth?.auth).auth ?? auth;
  const optionTabs: SubTab<McpOptionsTab>[] = [
    isStdio
      ? { value: 'launch', label: 'Launch' }
      : { value: 'headers', label: 'Headers', count: headerCount },
    {
      value: 'auth',
      label: 'Auth',
      ...(sentAuth.type !== 'none' ? { dot: true, title: 'Uses auth' } : {}),
    },
    ...(roots ? [{ value: 'roots' as const, label: 'Roots', count: roots.count }] : []),
  ];
  // The transport decides between Headers and Launch: show the one that is there.
  const optionTab = optionTabs.some((tab) => tab.value === selectedOption)
    ? selectedOption
    : (optionTabs[0] as SubTab<McpOptionsTab>).value;
  const optionCount =
    (isStdio ? 0 : headerCount) + (auth.type !== 'none' ? 1 : 0) + (roots?.count ?? 0);

  return (
    <>
      {/* Target bar: full width above the request/response split (RequestWorkspace hosts it). */}
      <TargetBarPortal>
        <div className="shrink-0">
          <Floater
            radius="pill"
            elevation="float"
            className="sp-target-bar sp-target-bar-dense flex items-center gap-2 px-2 min-h-11 py-1 min-w-0"
          >
            {transports.length > 1 && (
              <Segmented<McpTransportType>
                options={transports}
                value={connection.transport}
                onChange={(next) => {
                  // The transport is fixed for a live connection: disconnect first.
                  if (!isConnected && !isBusy) onTransportChange(next);
                }}
                size="sm"
                ariaLabel="MCP transport"
                disabled={isConnected || isBusy}
              />
            )}
            {isStdio ? (
              <VariableUrlInput
                placeholder="Command, e.g. npx or /usr/local/bin/my-mcp-server"
                value={stdioConfig.command}
                onValueChange={(command) => updateStdio({ ...stdioConfig, command })}
                variableScope="request"
                disabled={isBusy || isConnected}
                aria-label="MCP stdio command"
                className="sp-target-url flex-1 min-w-[140px] h-7"
                textClassName="px-1.5 text-sp-13 placeholder:italic"
              />
            ) : isConnected ? (
              <div className="sp-target-url flex-1 min-w-[140px] px-1 font-mono text-sp-13 max-sm:leading-10 text-sp-text truncate">
                <VariableText text={connection.url} emptyLabel="No URL" />
              </div>
            ) : (
              <VariableUrlInput
                placeholder="https://mcp.example.com/v1/server"
                value={connection.url}
                onValueChange={onUrlChange}
                variableScope="request"
                disabled={isBusy}
                aria-label="MCP server URL"
                className="sp-target-url flex-1 min-w-[140px] h-7"
                textClassName="px-1.5 text-sp-13 placeholder:italic"
              />
            )}
            <UnresolvedVariablesChip names={unresolvedVariables} />
            <CountToggle
              label="Options"
              count={optionCount}
              expanded={optionsOpen}
              onToggle={() => setOptionsOpen((open) => !open)}
            />
            {onCode && (
              <TargetBarIconButton
                onClick={onCode}
                label="Generate code"
                title="Generate cURL or TypeScript SDK code"
                icon={<Code2 className="h-3.5 w-3.5" aria-hidden="true" />}
              />
            )}
            <PrimaryAction
              state={isConnected ? 'live' : isBusy ? 'busy' : 'idle'}
              label="Connect"
              icon={<Play className="h-3.5 w-3.5" aria-hidden="true" />}
              onAction={() => void onConnect()}
              onDisconnect={() => void onDisconnect()}
              // Signing in happens in the browser and may never finish.
              onCancel={() => void onDisconnect()}
              disabled={!canConnect}
            />
          </Floater>

          {isBusy && desktop && isMcpOAuthFlow(auth) && (
            <p className="mt-2 px-3 text-sp-12 text-sp-muted" role="status">
              If a sign-in page opened in your browser, finish signing in there. Cancel stops
              waiting for it.
            </p>
          )}
          {isError && connection.lastError && (
            <Floater
              radius="pill"
              className="mt-2 break-words px-3 py-2 text-sp-12 text-danger"
              role="alert"
            >
              {connection.lastError}
            </Floater>
          )}
          {isStdio && !desktop && (
            <p className="mt-2 px-3 text-sp-12 text-sp-muted" role="note">
              {MCP_STDIO_WEB_ERROR}.
            </p>
          )}
          {isStdio && connection.stderr && (
            <McpStderrPanel stderr={connection.stderr} onClear={() => onClearStderr?.()} />
          )}

          {/* Stays mounted while closed: the roots editor holds unsaved edits. */}
          <Floater
            className={cn('mt-2 max-h-[50vh] overflow-y-auto', !optionsOpen && 'hidden')}
            role="group"
            aria-label="Connection options"
          >
            <SubTabBar<McpOptionsTab>
              tabs={optionTabs}
              value={optionTab}
              onChange={setSelectedOption}
              className="border-b-0"
              right={
                isConnected && connection.capabilities?.protocolVersion ? (
                  <span className="text-sp-12 text-sp-muted" data-testid="mcp-protocol-version">
                    Protocol version {connection.capabilities.protocolVersion}
                  </span>
                ) : undefined
              }
            />
            {optionsOpen && (
              <div className={cn('px-3 pt-1 pb-3', optionTab === 'roots' && 'hidden')}>
                {optionTab === 'launch' && (
                  <McpStdioFields
                    key={connection.id}
                    stdio={stdioConfig}
                    onChange={updateStdio}
                    disabled={isBusy || isConnected}
                  />
                )}
                {optionTab === 'headers' && (
                  <KeyValueTable
                    key={connection.id}
                    items={connection.headers}
                    onChange={onHeadersChange}
                    itemLabel="header"
                    addLabel="Add header"
                    resolvesVariables="request"
                    httpHeaders
                  />
                )}
                {optionTab === 'auth' && (
                  <McpAuthPanel
                    requestId={requestId}
                    auth={auth}
                    onChange={onAuthChange}
                    disabled={isConnected || isBusy}
                    serverUrl={connection.url}
                    connectionStatus={connection.status}
                  />
                )}
              </div>
            )}
            {roots && (
              <div className={cn('px-3 pt-1 pb-3', optionTab !== 'roots' && 'hidden')}>
                {roots.editor}
              </div>
            )}
          </Floater>
        </div>
      </TargetBarPortal>

      <Floater className="m-pane flex min-h-9 shrink-0 flex-wrap items-center gap-1 px-1 py-1">
        <Button
          variant={showCatalog ? 'secondary' : 'ghost'}
          size="sm"
          onClick={onToggleCatalog}
          aria-pressed={showCatalog}
          title={
            showCatalog
              ? 'Hide tools, resources and prompts'
              : 'Browse tools, resources and prompts'
          }
        >
          Tools
        </Button>
        <McpImportDialog hidden={prompting} />
        {onConformance && !isStdio && (
          <Button
            variant="ghost"
            size="sm"
            onClick={onConformance}
            disabled={!connection.url.trim() || isBusy}
            title="Check how the server follows the MCP specification"
          >
            Conformance
          </Button>
        )}
        {isConnected && (
          <div className="ml-auto flex items-center gap-3">
            {sessionActions}
            <TargetBarIconButton
              onClick={() => void onRefresh()}
              label="Reload tools"
              title="Reload tools, resources and prompts"
              icon={<RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
            />
          </div>
        )}
      </Floater>
    </>
  );
}
