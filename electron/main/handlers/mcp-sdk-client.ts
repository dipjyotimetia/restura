import {
  type AuthProvider,
  type Client,
  type ClientNotification,
  type ClientRequest,
  type CreateMessageResult,
  type ElicitResult,
  SSEClientTransport,
  StreamableHTTPClientTransport,
} from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { z } from 'zod';
import { ANY_OUTPUT_SCHEMA, RawResultClient } from './mcp-raw-result-client';
import type { TrackedChild } from './mcp-stdio-session';
import { McpSubscriptionManager } from './mcp-subscriptions';

export type McpSdkTransport = 'streamable-http' | 'http-sse';

/**
 * Fully resolved stdio launch (secrets already materialized, env already
 * allowlisted — see security/mcp-stdio-policy.ts). Spawned by the SDK's
 * `StdioClientTransport`, which uses cross-spawn with `shell: false`.
 */
export interface McpSdkStdioParams {
  command: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  onStderr?: (chunk: Buffer | string) => void;
  /** Called once the OS process exists, before the MCP handshake. */
  onSpawn?: (child: TrackedChild) => void;
}

export interface McpSdkTransportOptions {
  fetch: (url: string | URL, init?: RequestInit) => Promise<Response>;
  requestInit: RequestInit;
  /** MCP OAuth 2.1 (#856): main-side token source + 401 handler. */
  authProvider?: AuthProvider;
}

export interface McpSdkClientEvents {
  onNotification: (notification: unknown) => Promise<void>;
  onError: (error: Error) => void;
  onClose: () => void;
}

export interface McpSdkClient {
  connect(): Promise<void>;
  close(): Promise<void>;
  terminateSession(): Promise<void>;
  /** Whether the server gave this connection a session id, so one to `DELETE`. */
  hasSession(): boolean;
  /**
   * `signal` aborts the in-flight request; the SDK then sends
   * `notifications/cancelled` for its JSON-RPC id and ignores any late reply.
   */
  request(
    method: string,
    params: unknown,
    timeoutMs: number,
    signal?: AbortSignal
  ): Promise<unknown>;
  notification(method: string, params: unknown): Promise<void>;
  getProtocolVersion(): string;
  getServerCapabilities(): unknown;
  getServerVersion(): unknown;
  setEvents(events: McpSdkClientEvents): void;
  sendRootsListChanged(): Promise<void>;
}

/**
 * Server→client request handlers (#860). When supplied, the client advertises
 * the elicitation (form mode), sampling and roots{listChanged} capabilities;
 * the same handlers also fulfil 2026-07-28 `input_required` rounds.
 */
export interface McpSdkClientRequestHandlers {
  elicit(params: unknown, signal: AbortSignal): Promise<Record<string, unknown>>;
  createMessage(params: unknown, signal: AbortSignal): Promise<Record<string, unknown>>;
  listRoots(): { roots: Array<{ uri: string; name?: string | undefined }> };
}

interface McpSdkConnectCommon {
  events?: McpSdkClientEvents;
  clientRequests?: McpSdkClientRequestHandlers;
  onClientCreated?: (client: McpSdkClient) => void;
  /**
   * Pin the protocol era (conformance runs, #911). Default: auto-negotiate with
   * legacy fallback, which is what interactive sessions use.
   */
  era?: 'legacy' | 'modern';
}

export type McpSdkConnectOptions =
  | (McpSdkConnectCommon & {
      url: URL;
      transport: McpSdkTransport;
      transportOptions: McpSdkTransportOptions;
    })
  | (McpSdkConnectCommon & { transport: 'stdio'; stdio: McpSdkStdioParams });

/** First revision of the modern (server/discover) era. */
export const MCP_MODERN_PIN = '2026-07-28';

let clientVersion = '0.0.0';

/** The app version sent as `clientInfo.version`; set once when the MCP feature starts. */
export function setMcpClientVersion(version: string): void {
  clientVersion = version;
}

/** Bound on each step of renewing an expired session. */
const RENEW_TIMEOUT_MS = 30_000;

// Standard MCP methods are dispatched through the SDK's typed APIs below.
// The renderer may also inspect a server extension. v2 requires an explicit
// result schema for that opt-in path so a remote JSON-RPC error still reaches
// the caller instead of failing local request validation.
const EXTENSION_RESULT_SCHEMA = z.unknown();
// URL-mode elicitation is deliberately not advertised: it asks the client to
// open a server-chosen URL, which needs its own consent/SSRF design.
const CLIENT_REQUEST_CAPABILITIES = {
  elicitation: { form: {} },
  sampling: {},
  roots: { listChanged: true },
};

/**
 * Build the SDK stdio transport. Two deliberate choices:
 *  - `stderr: 'pipe'` so output reaches the UI log (bounded by the caller)
 *    instead of being inherited onto Restura's own stderr.
 *  - The process handle is surfaced via `onSpawn` so main can track and kill
 *    it. The SDK keeps it private (`_process`); we read it right after
 *    `start()` and fail closed (kill via close) if the shape ever changes.
 */
function createStdioTransport(params: McpSdkStdioParams): StdioClientTransport {
  const transport = new StdioClientTransport({
    command: params.command,
    args: params.args,
    cwd: params.cwd,
    env: params.env,
    stderr: 'pipe',
  });
  if (params.onStderr) transport.stderr?.on('data', params.onStderr);
  const start = transport.start.bind(transport);
  transport.start = async () => {
    await start();
    const child = (transport as unknown as { _process?: TrackedChild })._process;
    if (!child || typeof child.once !== 'function') {
      await transport.close().catch(() => undefined);
      throw new Error('MCP stdio transport did not expose its child process; refusing to run');
    }
    params.onSpawn?.(child);
  };
  return transport;
}

const RESOURCE_NOT_FOUND = -32002;

/** One SDK client with its transport; replaced as a whole when a session is renewed. */
interface SdkWire {
  transport: StreamableHTTPClientTransport | SSEClientTransport | StdioClientTransport;
  client: RawResultClient;
  /** Era-aware resources/subscribe vs subscriptions/listen (#872). */
  subscriptions: McpSubscriptionManager;
  /** Data of `-32002` errors by resource URI; the SDK rewrites them to `-32602`. */
  notFound: Map<string, unknown>;
}

class ResturaMcpSdkClient implements McpSdkClient {
  private readonly options: McpSdkConnectOptions;
  private wire: SdkWire;
  private events: McpSdkClientEvents | undefined;
  private progressSeq = 0;
  private closed = false;
  /** The shared re-initialize of an expired session, with the client it opens. */
  private renewal: { done: Promise<void>; wire: SdkWire } | undefined;
  /** Session state to restore on a renewed session. */
  private readonly subscribedUris = new Set<string>();
  private logLevel: unknown;

  constructor(options: McpSdkConnectOptions) {
    this.options = options;
    this.events = options.events;
    this.wire = this.createWire();
  }

  private createWire(): SdkWire {
    const { options } = this;
    let versionMode: 'auto' | 'legacy' | { pin: string } =
      options.era === 'legacy'
        ? 'legacy'
        : options.era === 'modern'
          ? { pin: MCP_MODERN_PIN }
          : 'auto';
    let transport: SdkWire['transport'];
    if (options.transport === 'stdio') {
      transport = createStdioTransport(options.stdio);
      // stdio uses the plain `initialize` handshake. `auto` negotiation would
      // spawn a hidden second copy of the server (the SDK's disposable
      // "sibling" probe) — an extra, untracked launch of a user-approved
      // command whose stderr is discarded. One consented launch, one process.
      versionMode = 'legacy';
    } else {
      transport =
        // SSEClientTransport is deprecated upstream but is the only way to reach
        // legacy HTTP+SSE servers; the SDK says clients should keep both.
        options.transport === 'streamable-http'
          ? new StreamableHTTPClientTransport(options.url, options.transportOptions)
          : new SSEClientTransport(options.url, options.transportOptions);
    }
    const notFound: SdkWire['notFound'] = new Map();
    // The SDK keeps a handler set before connect and calls it first.
    transport.onmessage = (message: unknown) => {
      const error = (message as { error?: { code?: unknown; data?: unknown } } | null)?.error;
      if (error?.code !== RESOURCE_NOT_FOUND) return;
      const uri = (error.data as { uri?: unknown } | null | undefined)?.uri;
      if (typeof uri === 'string') notFound.set(uri, error.data);
    };
    const client = new RawResultClient(
      { name: 'restura', version: clientVersion },
      {
        capabilities: options.clientRequests ? CLIENT_REQUEST_CAPABILITIES : {},
        versionNegotiation: { mode: versionMode },
        jsonSchemaValidator: ANY_OUTPUT_SCHEMA,
      }
    );
    if (options.clientRequests) installClientRequestHandlers(client, options.clientRequests);
    const subscriptions = new McpSubscriptionManager(client, (notification) => {
      void this.events?.onNotification(notification);
    });
    if (this.events) attachEvents(client, this.events);
    return { transport, client, subscriptions, notFound };
  }

  async connect(): Promise<void> {
    await this.wire.client.connect(this.wire.transport);
    this.openListChangedStream(this.wire);
  }

  /**
   * Modern servers only push list_changed on a listen stream (#858). Open it
   * in the background so a slow/absent ack never blocks the connect.
   */
  private openListChangedStream(wire: SdkWire): void {
    void wire.subscriptions.openListChangedStream().catch((err: unknown) => {
      this.events?.onError(err instanceof Error ? err : new Error(String(err)));
    });
  }

  close(): Promise<void> {
    this.closed = true;
    void this.renewal?.wire.client.close().catch(() => undefined);
    // closeAll() starts every listen-stream close synchronously, so the
    // cancels go out before the client (and transport) close — which itself
    // must start synchronously for the handler's dispose paths.
    const closingSubscriptions = this.wire.subscriptions.closeAll();
    return Promise.all([closingSubscriptions, this.wire.client.close()]).then(() => undefined);
  }

  hasSession(): boolean {
    const { transport } = this.wire;
    return transport instanceof StreamableHTTPClientTransport && transport.sessionId !== undefined;
  }

  async terminateSession(): Promise<void> {
    if (this.wire.transport instanceof StreamableHTTPClientTransport) {
      await this.wire.transport.terminateSession();
    }
  }

  /**
   * Run one exchange. A `404` to a request that carried a session id means the
   * server no longer knows the session (it expired, or the server restarted):
   * per spec, open a new one and send the request again, once.
   */
  private async withSession<T>(
    exchange: (wire: SdkWire) => Promise<T>,
    signal?: AbortSignal
  ): Promise<T> {
    const wire = this.wire;
    try {
      return await exchange(wire);
    } catch (error) {
      if (!this.isExpiredSession(wire, error) || signal?.aborted) throw error;
      await this.renewSession(wire);
      if (signal?.aborted) throw error;
      return await exchange(this.wire);
    }
  }

  private isExpiredSession(wire: SdkWire, error: unknown): boolean {
    return (
      !this.closed &&
      // A pinned era is a conformance run: it has to report the 404 itself.
      this.options.era === undefined &&
      wire.transport instanceof StreamableHTTPClientTransport &&
      wire.transport.sessionId !== undefined &&
      (error as { status?: unknown } | null)?.status === 404
    );
  }

  /** Requests that fail together share one renewal. */
  private async renewSession(expired: SdkWire): Promise<void> {
    if (this.wire !== expired) return;
    if (!this.renewal) {
      const wire = this.createWire();
      const done = this.replaceWire(expired, wire).finally(() => {
        this.renewal = undefined;
      });
      this.renewal = { done, wire };
    }
    await this.renewal.done;
  }

  private async replaceWire(expired: SdkWire, next: SdkWire): Promise<void> {
    const options = { timeout: RENEW_TIMEOUT_MS };
    // Until it is in use, its close is a failed attempt, not the end of the connection.
    detachEvents(next.client);
    try {
      await next.client.connect(next.transport, options);
      if (this.closed) throw new Error('MCP client is closed');
    } catch (error) {
      await next.client.close().catch(() => undefined);
      const reason = error instanceof Error ? error.message : String(error);
      throw new Error(`MCP session expired; could not start a new one: ${reason}`, {
        cause: error,
      });
    }
    if (this.events) attachEvents(next.client, this.events);
    detachEvents(expired.client);
    this.wire = next;
    void expired.subscriptions.closeAll();
    void expired.client.close().catch(() => undefined);
    this.openListChangedStream(next);

    const restore = [...this.subscribedUris].map((uri) =>
      next.subscriptions.subscribeResource({ uri }, options)
    );
    if (this.logLevel !== undefined) {
      restore.push(next.client.setLoggingLevel(this.logLevel as never, options) as Promise<never>);
    }
    for (const result of await Promise.allSettled(restore)) {
      if (result.status === 'rejected') this.events?.onError(result.reason as Error);
    }
  }

  async request(
    method: string,
    params: unknown,
    timeoutMs: number,
    signal?: AbortSignal
  ): Promise<unknown> {
    const options = { timeout: timeoutMs, ...(signal ? { signal } : {}) };
    try {
      const result = await this.withSession(
        (wire) => this.send(wire, method, params, options),
        signal
      );
      this.rememberSessionState(method, params);
      return result;
    } catch (error) {
      throw this.asSentByServer(error);
    }
  }

  private rememberSessionState(method: string, params: unknown): void {
    if (method === 'logging/setLevel') this.logLevel = (params as { level?: unknown }).level;
    const uri = (params as { uri?: unknown } | undefined)?.uri;
    if (typeof uri !== 'string') return;
    if (method === 'resources/subscribe') this.subscribedUris.add(uri);
    if (method === 'resources/unsubscribe') this.subscribedUris.delete(uri);
  }

  /** Undo the SDK's `-32002` → `-32602` rewrite: show the code the server sent. */
  private asSentByServer(error: unknown): unknown {
    const uri = (error as { data?: { uri?: unknown } } | null)?.data?.uri;
    const { notFound } = this.wire;
    if (!(error instanceof Error) || typeof uri !== 'string' || !notFound.has(uri)) return error;
    const data = notFound.get(uri);
    notFound.delete(uri);
    return Object.assign(new Error(error.message), { code: RESOURCE_NOT_FOUND, data });
  }

  private send(
    { client, subscriptions }: SdkWire,
    method: string,
    params: unknown,
    options: { timeout: number; signal?: AbortSignal }
  ): Promise<unknown> {
    switch (method) {
      case 'ping':
        return client.ping(options);
      case 'server/discover':
        return client.discover(options);
      case 'completion/complete':
        return client.complete(params as Parameters<Client['complete']>[0], options);
      case 'logging/setLevel':
        // Deprecated in the 2026-07-28 protocol, still valid for 2025-era servers
        // (the SDK rejects it on modern connections).
        return client.setLoggingLevel(
          (params as { level: Parameters<Client['setLoggingLevel']>[0] }).level,
          options
        );
      case 'tools/list':
        return client.listTools(params as Parameters<Client['listTools']>[0], options);
      case 'tools/call':
        return client.callToolRaw(params as Parameters<Client['callTool']>[0], {
          ...options,
          // A long-running tool that reports progress is alive: restart the
          // request deadline on each progress notification.
          resetTimeoutOnProgress: true,
          onprogress: this.progressForwarder(method, params),
        });
      case 'resources/list':
        return client.listResources(params as Parameters<Client['listResources']>[0], options);
      case 'resources/templates/list':
        return client.listResourceTemplates(
          params as Parameters<Client['listResourceTemplates']>[0],
          options
        );
      case 'resources/read':
        return client.readResource(params as Parameters<Client['readResource']>[0], options);
      case 'resources/subscribe':
        return subscriptions.subscribeResource(params, options);
      case 'resources/unsubscribe':
        return subscriptions.unsubscribeResource(params, options);
      case 'subscriptions/listen':
        // A listen stream is a long-lived handle, not a request/response; it
        // can't round-trip over IPC. Restura opens and owns these streams.
        return Promise.reject(
          new Error(
            'subscriptions/listen is managed by Restura: use resources/subscribe (list_changed streams open automatically)'
          )
        );
      case 'prompts/list':
        return client.listPrompts(params as Parameters<Client['listPrompts']>[0], options);
      case 'prompts/get':
        return client.getPrompt(params as Parameters<Client['getPrompt']>[0], options);
      default:
        return (client as Client).request(
          { method, params } as ClientRequest,
          EXTENSION_RESULT_SCHEMA,
          options
        );
    }
  }

  /**
   * Forward `notifications/progress` for an in-flight call to the renderer.
   * Supplying `onprogress` makes the SDK attach a progressToken; without it
   * servers never send progress at all.
   */
  private progressForwarder(method: string, params: unknown) {
    const progressKey = `${method}#${++this.progressSeq}`;
    const name = (params as { name?: unknown } | undefined)?.name;
    return (progress: { progress: number; total?: number; message?: string }) => {
      void this.events?.onNotification({
        method: 'notifications/progress',
        params: {
          ...progress,
          progressKey,
          requestMethod: method,
          ...(typeof name === 'string' ? { name } : {}),
        },
      });
    };
  }

  notification(method: string, params: unknown): Promise<void> {
    return this.withSession(({ client }) =>
      client.notification({ method, params } as ClientNotification)
    );
  }

  getProtocolVersion(): string {
    const protocolVersion = this.wire.client.getNegotiatedProtocolVersion();
    if (!protocolVersion) {
      throw new Error('MCP client connected without a negotiated protocol version');
    }
    return protocolVersion;
  }

  getServerCapabilities(): unknown {
    return this.wire.client.getServerCapabilities();
  }

  getServerVersion(): unknown {
    return this.wire.client.getServerVersion();
  }

  // Roots are deprecated in the 2026-07-28 protocol; kept for 2025-era servers.
  sendRootsListChanged(): Promise<void> {
    return this.withSession(({ client }) => client.sendRootsListChanged());
  }

  setEvents(events: McpSdkClientEvents): void {
    this.events = events;
    attachEvents(this.wire.client, events);
  }
}

function attachEvents(client: Client, events: McpSdkClientEvents): void {
  client.fallbackNotificationHandler = events.onNotification;
  client.onerror = events.onError;
  client.onclose = events.onClose;
}

function detachEvents(client: Client): void {
  client.fallbackNotificationHandler = undefined;
  client.onerror = undefined;
  client.onclose = undefined;
}

function installClientRequestHandlers(client: Client, handlers: McpSdkClientRequestHandlers) {
  // The SDK validates request params and result envelopes for elicitation and
  // sampling; the handlers own the human round-trip and content validation.
  client.setRequestHandler(
    'elicitation/create',
    async (request, ctx) =>
      (await handlers.elicit(request.params, ctx.mcpReq.signal)) as ElicitResult
  );
  // Sampling (and its CreateMessageResult type) is deprecated in the 2026-07-28
  // protocol; legacy servers still send it during the deprecation window.
  client.setRequestHandler(
    'sampling/createMessage',
    async (request, ctx) =>
      (await handlers.createMessage(request.params, ctx.mcpReq.signal)) as CreateMessageResult
  );
  client.setRequestHandler('roots/list', () => handlers.listRoots());
}

export async function connectMcpSdkClient(options: McpSdkConnectOptions): Promise<McpSdkClient> {
  const client = new ResturaMcpSdkClient(options);
  options.onClientCreated?.(client);
  try {
    await client.connect();
  } catch (error) {
    await client.close().catch(() => undefined);
    throw error;
  }
  return client;
}
