import type { DeepLinkPayload } from '@shared/deep-link';
import type {
  GitConflictResolution,
  GitMergeConflictDetail,
  GitMergeOutcome,
  GitMergeState,
  GitSyncResult,
} from '@shared/git-types';
import type { AgentLaunchCommand } from '@shared/mcp-server/control-bridge';
import type { ShareLinkSource } from '@shared/share/url';
import type { ProtocolSecretValue } from './protocols';

export interface ElectronNotificationAPI {
  isSupported: () => Promise<boolean>;
  show: (options: {
    title: string;
    body: string;
    silent?: boolean;
    urgency?: 'normal' | 'critical' | 'low';
  }) => Promise<{ success: boolean }>;
  requestComplete: (data: {
    status: number;
    time: number;
    url: string;
  }) => Promise<{ success: boolean }>;
  updateAvailable: (version: string) => Promise<{ success: boolean }>;
  error: (message: string) => Promise<{ success: boolean }>;
}

export interface ElectronStoreAPI {
  get: (key: string) => Promise<string | undefined>;
  set: (key: string, value: string) => Promise<void>;
  delete: (key: string) => Promise<void>;
  clear: () => Promise<void>;
  has: (key: string) => Promise<boolean>;
}

/**
 * Git operations for file-backed collections (read plus staging, commit, and
 * local branch create/checkout and scoped remote sync). All
 * operations are gated main-side by collection-manager's directory allowlist.
 */
export interface ElectronGitAPI {
  init: (
    directoryPath: string
  ) => Promise<{ ok: true; initialized: true } | { ok: false; error: string }>;
  status: (directoryPath: string) => Promise<
    | {
        ok: true;
        status: {
          files: Array<{ path: string; staged: string; unstaged: string }>;
          branch: string | null;
          ahead: number;
          behind: number;
          clean: boolean;
        };
      }
    // `code` carries a stable GitError code (e.g. 'not-a-repo') so callers can
    // branch without string-matching git's localized error message.
    | { ok: false; error: string; code?: string }
  >;
  log: (
    directoryPath: string,
    limit?: number
  ) => Promise<
    | {
        ok: true;
        commits: Array<{
          sha: string;
          abbreviatedSha: string;
          author: string;
          email: string;
          timestamp: number;
          subject: string;
        }>;
      }
    | { ok: false; error: string }
  >;
  diff: (
    directoryPath: string,
    filePath: string,
    staged?: boolean
  ) => Promise<{ ok: true; diff: string } | { ok: false; error: string }>;
  branchList: (directoryPath: string) => Promise<
    | {
        ok: true;
        branches: Array<{
          name: string;
          isCurrent: boolean;
          isRemote: boolean;
          upstream?: string;
          oid?: string;
        }>;
      }
    | { ok: false; error: string }
  >;
  add: (
    directoryPath: string,
    filePaths: string[]
  ) => Promise<{ ok: true; staged: true } | { ok: false; error: string }>;
  unstage: (
    directoryPath: string,
    filePaths: string[]
  ) => Promise<{ ok: true; unstaged: true } | { ok: false; error: string }>;
  /** Discards only renderer-confirmed files. */
  discard: (
    directoryPath: string,
    filePaths: string[]
  ) => Promise<{ ok: true; discarded: true } | { ok: false; error: string }>;
  commit: (
    directoryPath: string,
    message: string,
    options?: { all?: boolean; paths?: string[] }
  ) => Promise<
    { ok: true; commit: { sha: string; abbreviatedSha: string } } | { ok: false; error: string }
  >;
  createBranch: (
    directoryPath: string,
    name: string
  ) => Promise<{ ok: true; branch: string } | { ok: false; error: string }>;
  checkoutBranch: (
    directoryPath: string,
    name: string
  ) => Promise<{ ok: true; branch: string } | { ok: false; error: string }>;
  fetch: (
    directoryPath: string
  ) => Promise<
    { ok: true; remote: { remote: string } } | { ok: false; error: string; code?: string }
  >;
  pull: (
    directoryPath: string
  ) => Promise<
    { ok: true; result: { updated: boolean } } | { ok: false; error: string; code?: string }
  >;
  push: (
    directoryPath: string
  ) => Promise<
    | { ok: true; result: { remote: string; branch: string } }
    | { ok: false; error: string; code?: string }
  >;
  clone: (
    parentDirectory: string,
    remoteUrl: string,
    directoryName: string
  ) => Promise<
    { ok: true; workspace: { directoryPath: string } } | { ok: false; error: string; code?: string }
  >;
  mergeState: (
    directoryPath: string
  ) => Promise<{ ok: true; state: GitMergeState } | { ok: false; error: string; code?: string }>;
  startMerge: (
    directoryPath: string,
    sourceRef: string,
    expectedSha: string
  ) => Promise<
    { ok: true; outcome: GitMergeOutcome } | { ok: false; error: string; code?: string }
  >;
  getMergeConflict: (
    directoryPath: string,
    conflictId: string
  ) => Promise<
    { ok: true; conflict: GitMergeConflictDetail } | { ok: false; error: string; code?: string }
  >;
  resolveMergeConflict: (
    directoryPath: string,
    resolution: GitConflictResolution
  ) => Promise<{ ok: true; state: GitMergeState } | { ok: false; error: string; code?: string }>;
  abortMerge: (
    directoryPath: string
  ) => Promise<
    { ok: true; result: { aborted: true } } | { ok: false; error: string; code?: string }
  >;
  completeMerge: (
    directoryPath: string,
    message: string
  ) => Promise<
    | { ok: true; commit: { sha: string; abbreviatedSha: string } }
    | { ok: false; error: string; code?: string }
  >;
  /** One-click Sync: commit collection changes, fetch, merge (structured), push. */
  sync: (
    directoryPath: string,
    options?: { message?: string; mergeMessage?: string }
  ) => Promise<{ ok: true; result: GitSyncResult } | { ok: false; error: string; code?: string }>;
  /** Add or replace a remote (https://, ssh:// or git@ URLs only). */
  setRemote: (
    directoryPath: string,
    url: string,
    name?: string
  ) => Promise<
    { ok: true; result: { remote: string } } | { ok: false; error: string; code?: string }
  >;
  /** Hash of the collection folder's files (path + content); null when too large to tell. */
  worktreeFingerprint: (
    directoryPath: string
  ) => Promise<
    { ok: true; fingerprint: string | null } | { ok: false; error: string; code?: string }
  >;
}

export interface ElectronMockStatus {
  running: boolean;
  port?: number;
  baseUrl?: string;
  collectionId?: string;
  routeCount?: number;
}

export interface ElectronMockRoute {
  method: string;
  path: string;
  status: number;
  headers: Record<string, string>;
  body: string;
  bodyEncoding?: 'base64';
  delayMs?: number;
}

export interface ElectronMockAPI {
  start: (config: {
    collectionId: string;
    port?: number;
    routes: ElectronMockRoute[];
  }) => Promise<{ ok: true; status: ElectronMockStatus } | { ok: false; error: string }>;
  stop: () => Promise<{ ok: true; status: ElectronMockStatus } | { ok: false; error: string }>;
  status: () => Promise<{ ok: true; status: ElectronMockStatus } | { ok: false; error: string }>;
}

export interface ElectronCaptureBridgeStatus {
  running: boolean;
  port?: number;
}

export interface ElectronCaptureAPI {
  startBridge: () => Promise<
    { ok: true; status: ElectronCaptureBridgeStatus; token?: string } | { ok: false; error: string }
  >;
  stopBridge: () => Promise<
    { ok: true; status: ElectronCaptureBridgeStatus } | { ok: false; error: string }
  >;
  bridgeStatus: () => Promise<
    { ok: true; status: ElectronCaptureBridgeStatus } | { ok: false; error: string }
  >;
  // A captured session arrived over the loopback bridge, already converted to an
  // OpenCollection document the renderer should confirm-and-import.
  onReceived: (callback: (doc: unknown) => void) => () => void;
}

/** Status of the desktop MCP control server (ADR 0041). Mirrors `ControlServerStatus`. */
export interface ElectronMcpControlStatus {
  running: boolean;
  port?: number;
  url?: string;
  lastCallAt?: number;
  inFlight: number;
}

/** A tool call an agent made; mirrors `ToolCallEvent` in shared/mcp-server/control-bridge. */
export interface ElectronMcpControlToolCall {
  callId: string;
  tool: string;
  input: unknown;
  client?: { name: string; version?: string };
}

export type ElectronMcpControlToolResult =
  | { ok: true; data: unknown }
  | { ok: false; error: string };

/** How an agent launches `--mcp-server` for this install. */
export type ElectronMcpAgentLaunch = AgentLaunchCommand;

export interface ElectronMcpControlAPI {
  /** Every start mints a fresh token, so calling it again rotates the token. */
  start: (options?: { preferredPort?: number }) => Promise<
    | {
        ok: true;
        status: ElectronMcpControlStatus;
        token: string;
        launch: ElectronMcpAgentLaunch;
      }
    | { ok: false; error: string }
  >;
  stop: () => Promise<{ ok: true; status: ElectronMcpControlStatus }>;
  /** `token` is present while the server runs (trusted renderer only). */
  status: () => Promise<{
    ok: true;
    status: ElectronMcpControlStatus;
    token?: string;
    launch: ElectronMcpAgentLaunch;
  }>;
  /** Answer one forwarded tool call. `ok: false` → the call already settled. */
  sendToolResult: (payload: {
    callId: string;
    result: ElectronMcpControlToolResult;
  }) => Promise<{ ok: boolean }>;
  onToolCall: (callback: (call: ElectronMcpControlToolCall) => void) => () => void;
  onToolCancelled: (callback: (payload: { callId: string }) => void) => () => void;
}

export interface ElectronDeepLinkAPI {
  subscribe: (callback: (payload: DeepLinkPayload) => void) => () => void;
  /** Acknowledge by the envelope's `deliveryId`, never the target `id`. */
  acknowledge: (deliveryId: string) => Promise<{ ok: true }>;
  fetchImport: (
    url: string
  ) => Promise<{ ok: true; text: string; contentType?: string } | { ok: false; error: string }>;
  /**
   * Share-link ciphertext (`<origin>/api/share/<id>`, ADR 0047). A link the
   * user pasted honours their Security settings (`network`), so a self-host
   * share on the LAN or localhost opens; a `deep-link` source is public HTTPS
   * only, whatever `network` says (main enforces it).
   */
  fetchShare: (
    url: string,
    network: { allowLocalhost: boolean; allowPrivateIPs: boolean },
    source?: ShareLinkSource
  ) => Promise<{ ok: true; text: string; contentType?: string } | { ok: false; error: string }>;
}

export interface LogEntry {
  ts: number;
  method: string;
  url: string;
  status: number;
  durationMs: number;
  protocol: 'http' | 'grpc';
  error?: string;
}

export interface ElectronLogAPI {
  getHistory: (limit?: number) => Promise<LogEntry[]>;
  clear: () => Promise<void>;
}

export interface KeychainStatus {
  mode: 'safeStorage' | 'plaintext';
  reason?: 'no-keyring' | 'decrypt-failed';
  plaintextStores: string[];
  lastChecked: string;
}

export interface ElectronKeychainAPI {
  status: () => Promise<KeychainStatus>;
  rotate: () => Promise<{
    rotated: boolean;
    status: KeychainStatus;
    /** Free-text explanation from main when `rotated: false`. */
    reason?: string;
  }>;
}

export interface FileChangedEvent {
  type: 'modified' | 'added' | 'deleted';
  filePath: string;
  directoryPath: string;
  lastModified?: number;
}

export interface ElectronCollectionsAPI {
  loadFromDirectory: (path: string) => Promise<{
    success: boolean;
    collection?: unknown;
    error?: string;
  }>;
  saveToDirectory: (
    collection: unknown,
    path: string
  ) => Promise<{
    success: boolean;
    error?: string;
    /** Present when the save left something out. Item names only, never values. */
    redactions?: {
      credentialsRemovedFrom: string[];
      addressesBlankedIn: string[];
    };
  }>;
  /**
   * Write a directory export (Bruno / Postman v3) under `path`. With
   * `replace`, files matching the export layout inside `<path>/<subdir>` are
   * deleted first (never anything else, never through symlinks).
   */
  saveBrunoToDirectory: (
    entries: Array<{ relativePath: string; content: string }>,
    path: string,
    options?: { replace?: { layout: 'postman-v3' | 'bruno'; subdir: string } }
  ) => Promise<{ success: boolean; error?: string }>;
  /** Whether `<path>/<childName>` exists and is non-empty (no symlink is followed). */
  inspectExportTarget: (
    path: string,
    childName: string
  ) => Promise<{ exists: boolean; nonEmpty: boolean }>;
  watchDirectory: (path: string) => Promise<{ success: boolean; error?: string }>;
  unwatchDirectory: (path: string) => Promise<{ success: boolean; error?: string }>;
  selectDirectory: () => Promise<{ canceled: boolean; filePaths?: string[] }>;
  openInExplorer: (path: string) => Promise<{ success: boolean; error?: string }>;
  getFileInfo: (
    filePath: string
  ) => Promise<{ exists: boolean; lastModified?: number; size?: number; error?: string }>;
  onFileChanged: (callback: (event: FileChangedEvent) => void) => () => void;
  /**
   * Collection sync gate (ADR 0047): tell main the user's opt-in
   * (settings.collectionSync.enabled) and the collections.sync kill switch.
   * Main refuses folder sync, git Sync and bucket sync while it is closed.
   */
  setSyncGate: (state: { optIn: boolean; flag: boolean }) => Promise<{ ok: true }>;
  /** Folder sync (ADR 0047): enable conflict-copy detection and base snapshots for a directory. */
  setFolderSync: (
    directoryPath: string,
    enabled: boolean,
    /** The renderer mirrors disk, so disk becomes the base snapshot. */
    rendererClean?: boolean
  ) => Promise<{ success: boolean; error?: string; copiesFound?: number }>;
  /**
   * 3-way merge unsaved local state with external changes, in memory. Nothing
   * is written; `merged` returns the collection for the renderer to apply.
   */
  mergeExternal: (
    collection: unknown,
    directoryPath: string
  ) => Promise<
    | {
        success: true;
        status: 'unchanged' | 'merged' | 'conflicts';
        collection?: unknown;
        conflictPaths?: string[];
        /** Acknowledge with ackMergeExternal once `collection` is adopted. */
        mergeId?: string;
      }
    | { success: false; error: string }
  >;
  /** The renderer adopted merge `mergeId`: its disk versions become the renderer's own. */
  ackMergeExternal: (
    directoryPath: string,
    mergeId: string
  ) => Promise<{ success: boolean; error?: string }>;
  resolveSyncConflict: (
    directoryPath: string,
    /** `keep-both`: not a conflict; the copy becomes its own request. */
    resolution: GitConflictResolution | { conflictId: string; kind: 'keep-both' }
  ) => Promise<{ success: boolean; error?: string; remaining?: number }>;
  onSyncConflicts: (callback: (event: FolderSyncConflictsEvent) => void) => () => void;
}

export interface FolderSyncConflictsEvent {
  directoryPath: string;
  conflicts: GitMergeConflictDetail[];
}

export interface ElectronOwsWorkspaceAPI {
  list: (
    directoryPath: string
  ) => Promise<{ ok: true; workflowIds: string[] } | { ok: false; error: string }>;
  load: (
    directoryPath: string,
    workflowId: string
  ) => Promise<
    | {
        ok: true;
        artifact: {
          workflow: import('../../../shared/ows/workflow-profile').OwsWorkflow;
          bindings: import('../../../shared/ows/bindings').OwsBindings;
          layout: import('../../../shared/ows/bindings').OwsLayout;
        };
      }
    | { ok: false; error: string }
  >;
  save: (
    directoryPath: string,
    workflowId: string,
    artifact: {
      workflow: import('../../../shared/ows/workflow-profile').OwsWorkflow;
      bindings: import('../../../shared/ows/bindings').OwsBindings;
      layout: import('../../../shared/ows/bindings').OwsLayout;
    }
  ) => Promise<{ ok: true } | { ok: false; error: string }>;
  delete: (
    directoryPath: string,
    workflowId: string
  ) => Promise<{ ok: true } | { ok: false; error: string }>;
}

export interface ElectronSecretHandleDescriptor {
  label?: string;
  scope?: string;
  createdAt: number;
}

export interface ElectronSecretHandleSummary extends ElectronSecretHandleDescriptor {
  id: string;
}

/**
 * Renderer-callable IPC for the SecretRef pattern (ADR-0007). `resolve` is
 * deliberately absent — handles are resolved main-side only.
 *
 * `describe` (single) and `list` (many) are split channels so the renderer
 * always knows which return shape it's getting without inspecting key
 * presence on a union.
 */
export interface ElectronSecretsAPI {
  store: (args: {
    value: string;
    label?: string;
    scope?: string;
    id?: string;
  }) => Promise<{ ok: true; id: string } | { ok: false; error: string }>;
  delete: (id: string) => Promise<{ ok: true } | { ok: false; error: string }>;
  describe: (
    id: string
  ) => Promise<
    { ok: true; handle: ElectronSecretHandleDescriptor | null } | { ok: false; error: string }
  >;
  list: () => Promise<
    { ok: true; handles: ElectronSecretHandleSummary[] } | { ok: false; error: string }
  >;
  clear: () => Promise<{ ok: true } | { ok: false; error: string }>;
  /**
   * Duplicate handle `from` into handle `to` entirely in main — the renderer
   * moves a stored secret (e.g. a broker password into a saved preset) without
   * ever reading its plaintext. `copied: false` when `from` does not exist.
   */
  copy: (args: {
    from: string;
    to: string;
    label?: string;
  }) => Promise<{ ok: true; copied: boolean } | { ok: false; error: string }>;
}

/** Renderer-visible profile metadata only; resolved provider values stay in main. */
export interface ElectronExternalSecretsAPI {
  list: () => Promise<{
    profiles: import('../../../shared/secrets/external-secret-profile').ExternalSecretProfile[];
  }>;
  create: (
    input: import('../../../shared/secrets/external-secret-profile').ExternalSecretProfileInput
  ) => Promise<{
    profile: import('../../../shared/secrets/external-secret-profile').ExternalSecretProfile;
  }>;
  update: (
    profile: import('../../../shared/secrets/external-secret-profile').ExternalSecretProfile
  ) => Promise<{ ok: true }>;
  delete: (id: string) => Promise<{ ok: true }>;
  clear: () => Promise<{ ok: true }>;
}

export interface ElectronVaultAPI {
  /** `ok:false` only for keys the store cannot parse (e.g. `a[x`). */
  get: (key: string) => Promise<{ value: string | null; ok?: false; error?: string }>;
  set: (key: string, value: string) => Promise<{ ok: true } | { ok: false; error: string }>;
  unset: (key: string) => Promise<{ ok: true } | { ok: false; error: string }>;
  clear: () => Promise<{ ok: true }>;
}

export interface ElectronAiAPI {
  chat: (spec: {
    streamId: string;
    provider: 'openai' | 'anthropic' | 'openrouter' | 'openai-compatible';
    model: string;
    messages: Array<{
      role: 'system' | 'user' | 'assistant' | 'tool';
      content: string;
      toolCallId?: string;
      isError?: boolean;
      toolCalls?: Array<{ id: string; name: string; input: string; thoughtSignature?: string }>;
      reasoning?: import('../../../shared/protocol/ai/types').ReasoningBlock[];
    }>;
    apiKeyHandleId?: string;
    baseUrlOverride?: string;
    rawMode: boolean;
    maxOutputTokens?: number;
    tools?: Array<{ name: string; description: string; inputSchema: Record<string, unknown> }>;
  }) => Promise<{ ok: true; streamId: string } | { ok: false; error: string; cancelled?: true }>;
  cancel: (args: {
    streamId: string;
  }) => Promise<{ ok: boolean; alreadyDone?: boolean; error?: string }>;
  onChunk: (
    streamId: string,
    cb: (event: import('../../../shared/protocol/ai/types').ChatStreamEvent) => void
  ) => () => void;
  onEnd: (
    streamId: string,
    cb: (payload: { reason: 'done' | 'cancelled' | 'error' }) => void
  ) => () => void;
}

/**
 * AI Lab (Electron-only). Superset of the chat providers — adds local runtimes
 * (Ollama, generic OpenAI-compatible) and a non-streaming `complete` for evals /
 * LLM-as-judge. See electron/main/handlers/ai-lab-handler.ts.
 */
export interface AiLabModelSpec {
  provider: import('../../../shared/protocol/ai/types').Provider;
  model: string;
  messages: Array<{
    role: 'system' | 'user' | 'assistant' | 'tool';
    content: string;
    toolCallId?: string;
    isError?: boolean;
    toolCalls?: Array<{ id: string; name: string; input: string; thoughtSignature?: string }>;
    reasoning?: import('../../../shared/protocol/ai/types').ReasoningBlock[];
  }>;
  apiKeyHandleId?: string;
  baseUrlOverride?: string;
  rawMode: boolean;
  maxOutputTokens?: number;
  tools?: Array<{ name: string; description: string; inputSchema: Record<string, unknown> }>;
  effort?: import('../../../shared/protocol/ai/types').ReasoningEffort;
  responseSchema?: import('../../../shared/protocol/ai/types').ResponseSchema;
}

export interface AiLabDiscoverArgs {
  provider: import('../../../shared/protocol/ai/types').Provider;
  baseUrl: string;
  apiKeyHandleId?: string;
  /** Plaintext key for the pre-add discovery path (see AiLabDiscoverSchema). */
  apiKey?: string;
}

export interface ElectronAiLabAPI {
  exportTelemetry: (args: {
    config: import('../../../shared/agent-lab/telemetry-config').AgentTelemetryConfig;
    trace: import('../../../shared/agent-lab/telemetry').TelemetryTrace;
  }) => Promise<
    | {
        ok: true;
        delivery: {
          id: string;
          status: 'disabled' | 'queued' | 'sent' | 'failed';
          error?: string;
        };
      }
    | { ok: false; error: string }
  >;
  complete: (
    spec: AiLabModelSpec & { operationId: string }
  ) => Promise<
    | { ok: true; result: import('../../../shared/protocol/ai/types').CompletionResult }
    | { ok: false; error: string }
  >;
  cancelComplete: (args: {
    operationId: string;
  }) => Promise<{ ok: boolean; alreadyDone?: boolean; error?: string }>;
  stream: (
    spec: AiLabModelSpec & { streamId: string }
  ) => Promise<{ ok: true; streamId: string } | { ok: false; error: string }>;
  cancelStream: (args: {
    streamId: string;
  }) => Promise<{ ok: boolean; alreadyDone?: boolean; error?: string }>;
  listModels: (
    args: AiLabDiscoverArgs
  ) => Promise<
    | { ok: true; models: import('../../../shared/protocol/ai/model-discovery').DiscoveredModel[] }
    | { ok: false; error: string }
  >;
  testConnection: (
    args: AiLabDiscoverArgs
  ) => Promise<{ ok: true; modelCount: number } | { ok: false; error: string }>;
  onChunk: (
    streamId: string,
    cb: (event: import('../../../shared/protocol/ai/types').ChatStreamEvent) => void
  ) => () => void;
  onEnd: (
    streamId: string,
    cb: (payload: { reason: 'done' | 'cancelled' | 'error' }) => void
  ) => () => void;
}

export interface ElectronTelemetryAPI {
  /** Push the renderer's opt-in flag to main; gates Sentry crash/error reporting. */
  setConsent: (enabled: boolean) => Promise<{ ok: true }>;
}

export interface ElectronSecurityAPI {
  /** Push the hydrated renderer policy to main before execution begins. */
  setExecutionPolicy: (policy: {
    security: { allowLocalhost: boolean; allowPrivateIPs: boolean };
    proxy: {
      enabled: boolean;
      type: 'none' | 'http' | 'https' | 'socks4' | 'socks5';
      host: string;
      port: number;
      bypassList: string[];
      auth?: { username: string; password: ProtocolSecretValue };
    };
    timeout: number;
    tls: {
      verifySsl: boolean;
      serverCipherOrder: boolean;
      minTlsVersion?: 'TLSv1' | 'TLSv1.1' | 'TLSv1.2' | 'TLSv1.3';
      cipherSuites?: string;
    };
    certificates: {
      clientCert?: {
        format: 'pfx' | 'pem';
        pfx?: string;
        cert?: string;
        key?: string;
        passphrase?: ProtocolSecretValue;
      };
      caCert?: { pem: string };
      clientCertificates: Array<{
        id: string;
        host: string;
        port?: number;
        cert: {
          format: 'pfx' | 'pem';
          pfx?: string;
          cert?: string;
          key?: string;
          passphrase?: ProtocolSecretValue;
        };
      }>;
      caCertificates: Array<{ id: string; host: string; port?: number; pem: string }>;
    };
  }) => Promise<{ ok: true }>;
}

export interface ElectronBugReportAPI {
  getDiagnostics: () => Promise<{
    appVersion: string;
    platform: 'electron' | 'web';
    operatingSystem: string;
    browser: string;
    route: string;
    capturedAt: string;
    runtimeErrors: Array<{ message: string; count: number; stack?: string }>;
    requestLogs: Array<{
      timestamp: string;
      protocol: string;
      method: string;
      url: string;
      status: number;
      durationMs: number;
      error?: string;
    }>;
  }>;
  captureScreenshot: () => Promise<
    { ok: true; imageDataUrl: string } | { ok: false; error: string }
  >;
  copyScreenshot: (imageDataUrl: string) => Promise<{ ok: true } | { ok: false; error: string }>;
}
