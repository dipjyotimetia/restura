import { useEffect, useRef, useState } from 'react';
import { v4 as uuidv4 } from 'uuid';
import { useOptionalAnnouncer } from '@/components/shared/AriaLiveAnnouncer';
import { Floater } from '@/components/ui/spatial';
import {
  displayHost,
  McpClientRequestDialog,
} from '@/features/mcp/components/McpClientRequestDialog';
import { McpCodeDialog } from '@/features/mcp/components/McpCodeDialog';
import {
  McpConformanceDialog,
  type McpConformanceEndpoint,
} from '@/features/mcp/components/McpConformanceDialog';
import { McpConnectionPanel } from '@/features/mcp/components/McpConnectionPanel';
import {
  McpDiscoveryPanel,
  type McpDiscoveryTab,
} from '@/features/mcp/components/McpDiscoveryPanel';
import { McpInvokeForm } from '@/features/mcp/components/McpInvokeForm';
import { McpLogLevelPicker } from '@/features/mcp/components/McpLogLevelPicker';
import { McpPingButton } from '@/features/mcp/components/McpPingButton';
import { McpRootsPanel } from '@/features/mcp/components/McpRootsPanel';
import { McpTemplateForm } from '@/features/mcp/components/McpTemplateForm';
import { useMcpClientRequests } from '@/features/mcp/hooks/useMcpClientRequests';
import { useMcpConnectionActions } from '@/features/mcp/hooks/useMcpConnectionActions';
import { useMcpServerEvents } from '@/features/mcp/hooks/useMcpServerEvents';
import {
  type McpCall,
  McpClient,
  type McpCompletionRef,
  type McpLogLevel,
} from '@/features/mcp/lib/mcpClient';
import { pushMcpRoots } from '@/features/mcp/lib/mcpClientRequests';
import { supportsMcpServerEvents } from '@/features/mcp/lib/mcpEventBridge';
import { errorEntry } from '@/features/mcp/lib/mcpNotifications';
import {
  type McpOperation,
  parseMcpOperation,
  serializeMcpOperation,
} from '@/features/mcp/lib/mcpOperation';
import {
  useMcpNotificationStore,
  useMcpNotifications,
  useMcpSubscribedUris,
} from '@/features/mcp/store/useMcpNotificationStore';
import { type McpRoot, useMcpStore } from '@/features/mcp/store/useMcpStore';
import { useSendShortcut } from '@/hooks/useSendShortcut';
import { previewConnectText, resolveMcpConnect } from '@/lib/shared/connectSpec';
import { isElectron } from '@/lib/shared/platform';
import { keyValuePairsToRecord } from '@/lib/shared/utils';
import { useActiveRequest, useActiveTabId } from '@/store/selectors';
import { createProtocolConsoleEntry, useConsoleStore } from '@/store/useConsoleStore';
import { useRequestStore } from '@/store/useRequestStore';
import type { McpRequest } from '@/types';

const NO_ROOTS: McpRoot[] = [];
const MCP_REAUTH_PROMPT =
  'Your MCP sign-in expired and could not be refreshed — click Connect to sign in again.';

interface McpClientSession {
  connectionId: string;
  client: McpClient;
}

function discoveryTabFor(operation: McpOperation | null): McpDiscoveryTab {
  if (operation?.kind === 'prompt') return 'prompts';
  if (operation?.kind === 'resource') return 'resources';
  return 'tools';
}

/**
 * MCP workspace coordinator. It owns the connection-scoped client and the
 * console/log side effects; presentation modules receive callbacks only.
 *
 * Request config (url, transport, headers, auth, scripts) and the selected
 * operation (`defaultMethod`/`defaultParams`, see `mcpOperation.ts`) live on
 * the active tab's `McpRequest`, edited through `useRequestStore` like the
 * HTTP/gRPC builders, so Save to Collection persists them and opening a saved
 * item restores them. `useMcpStore` keeps the runtime session (status,
 * capabilities, log); its url/transport/headers are a one-way mirror of the
 * active tab so AI Lab can keep using connections as MCP profiles.
 */
export default function McpRequestBuilder() {
  const hasConnections = useMcpStore((state) => Object.keys(state.connections).length > 0);
  const activeConnectionId = useMcpStore((state) => state.activeConnectionId);
  const active = useMcpStore((state) =>
    activeConnectionId ? (state.connections[activeConnectionId] ?? null) : null
  );
  const {
    createConnection,
    setUrl,
    setTransport,
    setHeaders,
    setRoots,
    setStatus,
    setCapabilities,
    resetConnectionSession,
    appendLog,
    clearLog,
    appendStderr,
    clearStderr,
  } = useMcpConnectionActions();
  const request = useActiveRequest('mcp');
  const activeTabId = useActiveTabId();
  const updateRequest = useRequestStore((state) => state.updateRequest);
  const clientRef = useRef<McpClientSession | null>(null);
  const clientGenerationRef = useRef(0);
  const [showCatalog, setShowCatalog] = useState(false);
  const [selectedTemplateUri, setSelectedTemplateUri] = useState<string | null>(null);
  const [conformanceOpen, setConformanceOpen] = useState(false);
  const [codeOpen, setCodeOpen] = useState(false);
  const operation = request ? parseMcpOperation(request) : null;
  const [discoveryTab, setDiscoveryTab] = useState<McpDiscoveryTab>(() =>
    discoveryTabFor(operation)
  );
  const notifications = useMcpNotifications(active?.id);
  const subscribedUris = useMcpSubscribedUris(active?.id);

  // Server→client events (#858). Callbacks only touch refs/stable actions,
  // so they are safe to define before the early return below.
  const { attach: attachServerEvents, detach: detachServerEvents } = useMcpServerEvents({
    onListChanged: () => {
      const session = clientRef.current;
      if (!session) return;
      const generation = clientGenerationRef.current;
      void session.client.discoverCapabilities().then((capabilities) => {
        if (
          clientGenerationRef.current !== generation ||
          clientRef.current?.client !== session.client
        ) {
          return;
        }
        if ('error' in capabilities) {
          useMcpNotificationStore
            .getState()
            .push(session.connectionId, errorEntry(`Re-discovery failed: ${capabilities.error}`));
          return;
        }
        setCapabilities(session.connectionId, capabilities);
      });
    },
    onUpstreamClosed: (connectionId, reason, error) => {
      const closed = clientRef.current;
      if (closed?.connectionId === connectionId) {
        clientGenerationRef.current += 1;
        clientRef.current = null;
        // Main already dropped the session; release the dead client's own
        // listeners (stderr) so a reconnect doesn't stack a second one.
        closed.client.release();
      }
      setStatus(
        connectionId,
        'error',
        error ? `Connection closed: ${error}` : `Server closed the connection (${reason})`
      );
    },
  });

  useEffect(() => {
    if (!hasConnections) createConnection('');
  }, [hasConnections, createConnection]);

  // Each tab restores its own saved operation's catalog tab.
  const operationRef = useRef(operation);
  operationRef.current = operation;
  useEffect(() => {
    if (activeTabId) setDiscoveryTab(discoveryTabFor(operationRef.current));
  }, [activeTabId]);

  // One-way mirror of the tab's endpoint onto the connection profile.
  const activeConnectionIdForMirror = active?.id;
  const mirrorUrl = request?.url;
  const mirrorTransport = request?.transport;
  const mirrorHeaders = request?.headers;
  useEffect(() => {
    if (!activeConnectionIdForMirror) return;
    const connection = useMcpStore.getState().connections[activeConnectionIdForMirror];
    if (!connection) return;
    if (mirrorUrl !== undefined && connection.url !== mirrorUrl) {
      setUrl(activeConnectionIdForMirror, mirrorUrl);
    }
    if (mirrorTransport !== undefined && connection.transport !== mirrorTransport) {
      setTransport(activeConnectionIdForMirror, mirrorTransport);
    }
    if (mirrorHeaders !== undefined && connection.headers !== mirrorHeaders) {
      setHeaders(activeConnectionIdForMirror, mirrorHeaders);
    }
  }, [
    activeConnectionIdForMirror,
    mirrorUrl,
    mirrorTransport,
    mirrorHeaders,
    setUrl,
    setTransport,
    setHeaders,
  ]);

  // The live session was opened with one tab's endpoint: drop it when the
  // component unmounts, the connection changes, or another MCP tab activates.
  const activeIdForCleanup = active?.id;
  useEffect(() => {
    return () => {
      clientGenerationRef.current += 1;
      const session = clientRef.current;
      if (session && session.connectionId === activeIdForCleanup) {
        clientRef.current = null;
        void session.client.disconnect();
      }
      detachServerEvents();
      if (activeIdForCleanup) {
        resetConnectionSession(activeIdForCleanup);
        useMcpNotificationStore.getState().resetSubscriptions(activeIdForCleanup);
      }
    };
  }, [activeIdForCleanup, activeTabId, resetConnectionSession, detachServerEvents]);

  // Server→client requests (elicitation / sampling) are desktop-only (#860).
  useMcpClientRequests(active?.id, active?.status);

  const announcer = useOptionalAnnouncer();
  const sendShortcut = useSendShortcut();
  if (!active || !request) return null;

  // Screen readers hear the outcome of a tool call; the Result panel is not a live region.
  const announceToolResult = (name: string, result: McpCall): void => {
    if (!announcer) return;
    if (!result.ok) {
      if (result.cancelled) announcer.announceStatus(`Tool ${name} cancelled`);
      else announcer.announceError(`Tool ${name} failed: ${result.error}`);
      return;
    }
    const toolError = (result.result as { isError?: unknown } | null)?.isError === true;
    if (toolError) announcer.announceError(`Tool ${name} returned an error`);
    else announcer.announceSuccess(`Tool ${name} finished in ${Math.round(result.durationMs)} ms`);
  };

  const update = (patch: Partial<McpRequest>) => updateRequest(patch);

  /**
   * Persist the selected operation; no-op (and no dirty flag) when it is
   * semantically unchanged — saved params may be formatted differently.
   */
  const persistOperation = (next: McpOperation) => {
    const fields = serializeMcpOperation(next);
    const current = operation ? serializeMcpOperation(operation) : null;
    if (
      current &&
      fields.defaultMethod === current.defaultMethod &&
      fields.defaultParams === current.defaultParams
    ) {
      return;
    }
    update(fields);
  };

  const selectedToolName = operation?.kind === 'tool' ? operation.name : null;
  const selectedPromptName = operation?.kind === 'prompt' ? operation.name : null;

  const tools = active.capabilities?.tools ?? [];
  const resources = active.capabilities?.resources ?? [];
  const prompts = active.capabilities?.prompts ?? [];
  const advertised = active.capabilities?.capabilities;
  const discoveredTemplates = active.capabilities?.resourceTemplates ?? [];
  const templates =
    advertised?.resources || discoveredTemplates.length > 0 ? discoveredTemplates : undefined;
  const supportsCompletion = advertised?.completions !== undefined;
  const supportsLogging = advertised?.logging !== undefined;

  // The conformance probe uses the connection's endpoint; unappliable auth
  // fails the run closed — an anonymous probe would report misleading 401s.
  const resolveEndpoint = (): McpConformanceEndpoint => {
    const spec = resolveMcpConnect(request);
    if (!spec.ok) return { error: spec.error };
    return {
      url: spec.url,
      // stdio has no URL, so the Conformance action is disabled for it.
      transport: spec.transport === 'stdio' ? ('streamable-http' as const) : spec.transport,
      headers: spec.headers,
      ...(spec.mainSideAuth ? { auth: spec.mainSideAuth } : {}),
    };
  };

  const buildClient = (): McpClient | { error: string } => {
    const spec = resolveMcpConnect(request);
    if (!spec.ok) return { error: spec.error };
    const connectionId = active.id;
    return new McpClient({
      url: spec.url,
      transport: spec.transport,
      headers: spec.headers,
      ...(spec.mainSideAuth ? { auth: spec.mainSideAuth } : {}),
      connectionId,
      ...(spec.stdio
        ? {
            stdio: spec.stdio,
            onStderr: (text: string) => appendStderr(connectionId, text),
          }
        : {}),
    });
  };

  // Keep the store log and unified console in one callback so every interactive
  // MCP invocation has identical result visibility.
  // stdio has no URL; label console entries by command only (args may hold secrets).
  const consoleUrl =
    request.transport === 'stdio' ? `stdio:${request.stdio?.command ?? ''}` : request.url;
  const logCall = (
    method: string,
    params: unknown,
    result: McpCall,
    outputSchema?: unknown
  ): void => {
    // #856: the desktop OAuth session lapsed and couldn't refresh — prompt a
    // fresh sign-in (Connect re-runs the browser flow).
    if (!result.ok && result.authRequired) {
      setStatus(active.id, 'error', MCP_REAUTH_PROMPT);
    }
    appendLog(active.id, {
      method,
      params,
      ...(outputSchema !== undefined ? { outputSchema } : {}),
      ...(result.ok
        ? { result: result.result }
        : {
            error: result.error,
            ...(result.cancelled ? { cancelled: true } : {}),
            ...(result.jsonRpcError ? { jsonRpcError: result.jsonRpcError } : {}),
          }),
      durationMs: result.durationMs,
    });

    const body = JSON.stringify(
      result.ok ? result.result : { error: result.error, jsonRpcError: result.jsonRpcError },
      null,
      2
    );
    useConsoleStore.getState().addEntry(
      createProtocolConsoleEntry({
        protocol: 'mcp',
        method,
        url: consoleUrl,
        ...(params !== undefined ? { body: JSON.stringify(params, null, 2) } : {}),
        response: {
          id: uuidv4(),
          requestId: active.id,
          status: result.ok ? 200 : 0,
          statusText: result.ok ? 'OK' : result.cancelled ? 'Cancelled' : (result.error ?? 'Error'),
          headers: {},
          body: body ?? '',
          size: body ? new TextEncoder().encode(body).length : 0,
          time: result.durationMs,
          timestamp: Date.now(),
        },
        nativeDraft: {
          kind: 'mcp',
          credentialsOmitted: true,
          url: request.url,
          transport: request.transport,
          headers: keyValuePairsToRecord(request.headers),
          method,
          ...(params !== undefined && { params: JSON.stringify(params, null, 2) }),
        },
      })
    );
  };

  const handleConnect = async () => {
    const generation = clientGenerationRef.current + 1;
    clientGenerationRef.current = generation;
    const previousSession = clientRef.current;
    clientRef.current = null;
    void previousSession?.client.disconnect();
    resetConnectionSession(active.id);
    clearStderr(active.id);
    const built = buildClient();
    if ('error' in built) {
      setStatus(active.id, 'error', built.error);
      return;
    }
    setStatus(active.id, 'connecting');
    const client = built;
    clientRef.current = { connectionId: active.id, client };
    const isCurrent = () =>
      clientGenerationRef.current === generation && clientRef.current?.client === client;
    // A failed step after the client was installed must not strand it: drop
    // it from clientRef, detach its event listeners and close whatever main /
    // the proxy already opened, so `error` never coexists with a live session.
    const abandon = (message: string) => {
      clientRef.current = null;
      detachServerEvents();
      void client.disconnect();
      setStatus(active.id, 'error', message);
    };

    // Roots must be in main before the server can ask for them.
    if (isElectron()) {
      const pushed = await pushMcpRoots(active.id, active.roots ?? NO_ROOTS);
      if (!isCurrent()) return;
      if (!pushed.ok) {
        abandon(pushed.error);
        return;
      }
    }
    // Subscribe BEFORE connect: main can emit during the handshake.
    useMcpNotificationStore.getState().resetSubscriptions(active.id);
    // Refresh bumps the generation but keeps the session, so events are keyed
    // on session (client) identity rather than the discovery generation.
    attachServerEvents(active.id, () => clientRef.current?.client === client);
    const open = await client.connect();
    if (!isCurrent()) return;
    if (!open.ok) {
      abandon(open.authRequired ? MCP_REAUTH_PROMPT : open.error);
      return;
    }
    const capabilities = await client.discoverCapabilities();
    if (!isCurrent()) return;
    if ('error' in capabilities) {
      abandon(capabilities.error);
      return;
    }
    setCapabilities(active.id, capabilities);
    setStatus(active.id, 'connected');
  };

  const handleDisconnect = async () => {
    clientGenerationRef.current += 1;
    const session = clientRef.current;
    if (session?.connectionId === active.id) clientRef.current = null;
    detachServerEvents();
    useMcpNotificationStore.getState().resetSubscriptions(active.id);
    resetConnectionSession(active.id);
    if (session?.connectionId === active.id) await session.client.disconnect();
  };

  const handleRefresh = async () => {
    const session = clientRef.current;
    if (active.status !== 'connected' || session?.connectionId !== active.id) return;
    const generation = clientGenerationRef.current + 1;
    clientGenerationRef.current = generation;
    resetConnectionSession(active.id);
    setStatus(active.id, 'connecting');
    const capabilities = await session.client.discoverCapabilities();
    if (
      clientGenerationRef.current !== generation ||
      clientRef.current?.client !== session.client
    ) {
      return;
    }
    if ('error' in capabilities) {
      // `getCurrentClient` refuses a non-connected session, so a session left
      // behind here would be live but unusable: close it (Connect reopens).
      clientRef.current = null;
      detachServerEvents();
      void session.client.disconnect();
      setStatus(active.id, 'error', capabilities.error);
      return;
    }
    setCapabilities(active.id, capabilities);
    setStatus(active.id, 'connected');
  };

  const getCurrentClient = (): McpClient | null => {
    const session = clientRef.current;
    if (active.status !== 'connected' || session?.connectionId !== active.id) return null;
    return session.client;
  };

  const eventsSupported = supportsMcpServerEvents();
  const canSubscribe =
    eventsSupported &&
    active.status === 'connected' &&
    active.capabilities?.capabilities?.resources?.subscribe === true;

  const toggleResourceSubscription = async (uri: string, subscribe: boolean) => {
    const client = getCurrentClient();
    if (!client) return;
    const result = subscribe
      ? await client.subscribeResource(uri)
      : await client.unsubscribeResource(uri);
    logCall(subscribe ? 'resources/subscribe' : 'resources/unsubscribe', { uri }, result);
    const notificationStore = useMcpNotificationStore.getState();
    if (result.ok) {
      notificationStore.setSubscribed(active.id, uri, subscribe);
    } else {
      notificationStore.push(
        active.id,
        errorEntry(`${subscribe ? 'Subscribe' : 'Unsubscribe'} failed: ${result.error}`)
      );
    }
  };

  // Completion is non-interactive plumbing: not written to the call log/console.
  const completeWith =
    (ref: McpCompletionRef) =>
    async (
      argument: { name: string; value: string },
      context: Record<string, string>
    ): Promise<string[]> => {
      const client = getCurrentClient();
      if (!client) return [];
      const filled = Object.fromEntries(Object.entries(context).filter(([, v]) => v !== ''));
      return client.complete(ref, argument, filled);
    };

  const handlePing = async () => {
    const client = getCurrentClient();
    if (!client) return { ok: false, durationMs: 0, error: 'Not connected' };
    const result = await client.ping();
    logCall('ping', undefined, result);
    return result.ok
      ? { ok: true, durationMs: result.durationMs }
      : { ok: false, durationMs: result.durationMs, error: result.error };
  };

  const handleSetLogLevel = async (level: McpLogLevel) => {
    const client = getCurrentClient();
    if (!client) return { ok: false, error: 'Not connected' };
    const result = await client.setLogLevel(level);
    logCall('logging/setLevel', { level }, result);
    return result.ok ? { ok: true } : { ok: false, error: result.error };
  };

  const selectedTemplate = templates?.find((t) => t.uriTemplate === selectedTemplateUri) ?? null;

  sendShortcut.current =
    active.status === 'disconnected' || active.status === 'error'
      ? (request.transport === 'stdio' ? request.stdio?.command.trim() : request.url.trim())
        ? () => void handleConnect()
        : null
      : null;

  return (
    <div className="flex flex-col h-full overflow-hidden bg-transparent">
      <McpConnectionPanel
        connection={{
          ...active,
          url: request.url,
          transport: request.transport,
          headers: request.headers,
        }}
        showCatalog={showCatalog}
        onToggleCatalog={() => setShowCatalog((visible) => !visible)}
        onUrlChange={(url) => update({ url })}
        onTransportChange={(transport) => update({ transport })}
        onHeadersChange={(headers) => update({ headers })}
        stdio={request.stdio}
        onStdioChange={(stdio) => update({ stdio })}
        onClearStderr={() => clearStderr(active.id)}
        requestId={request.id}
        auth={request.auth ?? { type: 'none' }}
        onAuthChange={(auth) => update({ auth })}
        onConnect={handleConnect}
        onDisconnect={handleDisconnect}
        onRefresh={handleRefresh}
        onConformance={() => setConformanceOpen(true)}
        onCode={() => setCodeOpen(true)}
      />
      <McpCodeDialog open={codeOpen} onOpenChange={setCodeOpen} request={request} />
      <McpConformanceDialog
        open={conformanceOpen}
        onOpenChange={setConformanceOpen}
        getEndpoint={resolveEndpoint}
        tools={tools}
      />
      {isElectron() && (
        <McpRootsPanel
          roots={active.roots ?? NO_ROOTS}
          onSave={async (roots) => {
            const result = await pushMcpRoots(active.id, roots);
            if (result.ok) setRoots(active.id, roots);
            return result;
          }}
        />
      )}
      <McpClientRequestDialog
        connectionId={active.id}
        connectionName={request.name || 'MCP connection'}
        serverHost={displayHost(previewConnectText(request.url))}
        localCommand={
          request.transport === 'stdio'
            ? previewConnectText(request.stdio?.command ?? '').trim()
            : undefined
        }
      />

      {active.status === 'connected' && (
        <div className="flex items-center gap-3 px-3 pb-2 shrink-0">
          <McpPingButton onPing={handlePing} />
          {supportsLogging && <McpLogLevelPicker onSetLevel={handleSetLogLevel} />}
        </div>
      )}

      <div className="flex-1 flex gap-2.5 px-3 pb-3 overflow-hidden min-h-0">
        {showCatalog && (
          <McpDiscoveryPanel
            connected={active.status === 'connected'}
            tools={tools}
            resources={resources}
            templates={templates}
            selectedTemplateUri={selectedTemplateUri}
            onTemplateSelect={setSelectedTemplateUri}
            prompts={prompts}
            log={active.log}
            selectedToolName={selectedToolName}
            selectedPromptName={selectedPromptName}
            onToolSelect={(name) => {
              if (name !== selectedToolName) persistOperation({ kind: 'tool', name });
            }}
            onPromptSelect={(name) => {
              if (name !== selectedPromptName) persistOperation({ kind: 'prompt', name });
            }}
            onReadResource={async (uri) => {
              persistOperation({ kind: 'resource', uri });
              const client = getCurrentClient();
              if (!client) return;
              const result = await client.readResource(uri);
              logCall('resources/read', { uri }, result);
            }}
            onClearLog={() => clearLog(active.id)}
            onHide={() => setShowCatalog(false)}
            tab={discoveryTab}
            onTabChange={setDiscoveryTab}
            {...(eventsSupported
              ? {
                  events: {
                    entries: notifications,
                    onClear: () => useMcpNotificationStore.getState().clear(active.id),
                  },
                }
              : {})}
            {...(canSubscribe
              ? {
                  resourceSubscriptions: {
                    subscribed: subscribedUris,
                    onToggle: toggleResourceSubscription,
                  },
                }
              : {})}
          />
        )}

        <Floater
          radius="panel"
          elevation="float"
          className="flex-1 min-w-0 bg-sp-surface border border-sp-line flex flex-col overflow-hidden min-h-0"
        >
          {discoveryTab === 'templates' ? (
            <McpTemplateForm
              template={selectedTemplate}
              onRead={async (uri) => {
                persistOperation({ kind: 'resource', uri });
                const client = getCurrentClient();
                if (!client) return;
                const result = await client.readResource(uri);
                logCall('resources/read', { uri }, result);
              }}
              onComplete={
                supportsCompletion
                  ? (uriTemplate, argument, context) =>
                      completeWith({ type: 'ref/resource', uri: uriTemplate })(argument, context)
                  : undefined
              }
            />
          ) : (
            <McpInvokeForm
              tab={discoveryTab}
              tool={tools.find((tool) => tool.name === selectedToolName) ?? null}
              prompt={prompts.find((prompt) => prompt.name === selectedPromptName) ?? null}
              toolArguments={operation?.kind === 'tool' ? operation.arguments : undefined}
              onToolArgumentsChange={(args) => {
                if (selectedToolName) {
                  persistOperation({ kind: 'tool', name: selectedToolName, arguments: args });
                }
              }}
              promptArguments={operation?.kind === 'prompt' ? operation.arguments : undefined}
              onPromptArgumentsChange={(args) => {
                if (selectedPromptName) {
                  persistOperation({ kind: 'prompt', name: selectedPromptName, arguments: args });
                }
              }}
              onCall={async (tool, args, signal) => {
                const client = getCurrentClient();
                if (!client) return;
                const result = await client.callTool(tool.name, args, signal);
                logCall(`tools/call:${tool.name}`, args, result, tool.outputSchema);
                announceToolResult(tool.name, result);
              }}
              onGet={async (prompt, args, signal) => {
                const client = getCurrentClient();
                if (!client) return;
                const result = await client.getPrompt(prompt.name, args, signal);
                logCall(`prompts/get:${prompt.name}`, args, result);
              }}
              onCompletePrompt={
                supportsCompletion
                  ? (promptName, argument, context) =>
                      completeWith({ type: 'ref/prompt', name: promptName })(argument, context)
                  : undefined
              }
            />
          )}
        </Floater>
      </div>
    </div>
  );
}
