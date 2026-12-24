import type { McpServerSettings } from '@shared/mcp-server/settings';
import type { Provider } from '@shared/protocol/ai/types';
import type {
  CaCert,
  ClientCert,
  HostCaCert,
  HostClientCert,
  MinTlsVersion,
  ProxyConfig,
} from './security';

export const UI_DENSITIES = ['comfortable', 'compact'] as const;
export type UiDensity = (typeof UI_DENSITIES)[number];

export interface AppSettings {
  proxy: ProxyConfig;
  defaultTimeout: number;
  followRedirects: boolean;
  maxRedirects: number;
  // Largest HTTP response the desktop app reads, in MB (`RESPONSE_LIMIT_MB`).
  // The web proxy has its own fixed limit. Absent = the default.
  maxResponseMb?: number;
  verifySsl: boolean;
  autoSaveHistory: boolean;
  maxHistoryItems: number;
  theme: 'light' | 'dark' | 'system';
  // Layout settings
  layoutOrientation: 'vertical' | 'horizontal';
  // Request/response split ratio as a percentage of the first (request) panel.
  // Persisted so the divider position survives reload. Optional: pre-existing
  // persisted settings predate it and fall back to a 50/50 default in the UI.
  requestResponseSplit?: number;
  // Config/log split for the streaming clients (SSE, WebSocket), as a
  // percentage of the config pane. Optional: absent = default.
  streamSplit?: number;
  // Collapsed sidebar (Cmd/Ctrl+B). Optional: absent = expanded.
  sidebarCollapsed?: boolean;
  // Sidebar column width in px (desktop/wide layout). Optional: absent = default.
  sidebarWidth?: number;
  // Last language picked in the code generator (a codeGenerators key).
  codegenLanguage?: string;
  // Security settings
  allowLocalhost?: boolean;
  allowPrivateIPs?: boolean;
  // Certificate settings (global — applied to every HTTPS request)
  clientCert?: ClientCert;
  caCert?: CaCert;
  // Per-domain certificates (desktop-only). Matched most-specific-first by
  // `certMatcher.selectCertForUrl`; a match takes precedence over the global
  // clientCert/caCert above for that host.
  clientCertificates?: HostClientCert[];
  caCertificates?: HostCaCert[];
  // Redirect policy defaults — mirrors RequestSettings; per-request settings still override these.
  followOriginalMethod?: boolean;
  followAuthHeader?: boolean;
  stripReferer?: boolean;
  // URL & cookie defaults
  encodeUrlAutomatically?: boolean;
  disableCookieJar?: boolean;
  // TLS defaults (desktop-only enforcement)
  serverCipherOrder?: boolean;
  minTlsVersion?: MinTlsVersion;
  cipherSuites?: string;
  // Telemetry (Gap #2c). Defaults to ON (opt-out). Gates the renderer→Worker
  // error sink (web) and, on desktop, Sentry crash/error reporting (native
  // minidumps + main/renderer JS errors) — never request payloads, headers, or
  // response bodies. The flag is mirrored to the Electron main process so it can
  // gate Sentry; see electron/main/lifecycle/sentry.ts and electron/main/lifecycle/telemetry-consent.ts.
  telemetry?: {
    errorsEnabled: boolean;
  };
  // Spatial Depth accent preset; drives --sp-accent CSS variable
  accent?: SpatialAccent;
  // When on, the accent follows the active tab's protocol colour instead of
  // `accent` (which stays the fallback). Absent = off.
  accentFollowsProtocol?: boolean;
  // UI density. `compact` tightens Tailwind's spacing scale so more fits on
  // screen; text size is unchanged. Absent = comfortable.
  density?: UiDensity;
  // Desktop auto-updater preferences (Electron only). Synced to the main
  // process via window.electron.updater.setConfig. `beta` maps to prerelease.
  autoUpdate?: AutoUpdateSettings;
  // Semantic-assertion judge (rs.judge in test scripts). Desktop-only for now
  // (web has no /api/ai route). See src/lib/shared/judgeBridge.ts.
  judge?: JudgeSettings;
  // Web native-app banner dismissal; the banner is shown again after this timestamp.
  nativeAppDownloadBannerDismissedUntil?: number;
  // gRPC request JSON keys the method's input type doesn't define (#944):
  // `warn` (default) lints them live and sends without them, `block` refuses
  // the send, `off` drops them silently.
  grpcUnknownFields?: GrpcUnknownFieldsMode;
  // Desktop MCP control server (ADR 0041): on/off, approval mode and the
  // per-collection / per-environment consent agents are held to. Absent =
  // DEFAULT_MCP_SERVER_SETTINGS (off, everything hidden).
  mcpServer?: McpServerSettings;
  // Opt-in collection sync and sharing (ADR 0047). Absent or `enabled: false`
  // = every sync/share surface stays hidden. Off by default.
  collectionSync?: CollectionSyncSettings;
  // What scripts in each collection may reach, keyed by collection id. Kept
  // in local settings, never on the collection itself, so an imported, shared
  // or synced collection cannot grant itself access. Absent = everything off.
  collectionScriptPermissions?: Record<string, CollectionScriptPermissions>;
}

/**
 * Script powers a collection's scripts get only when the user turns them on
 * (Collection settings > Scripts). Absent or `false` = off.
 */
export interface CollectionScriptPermissions {
  /** `rs.vault` / `pm.vault` get, set and unset. */
  vault?: boolean;
  /**
   * `pm.cookies.jar()` for any domain. Off: the jar reaches only cookies for
   * the current request's host.
   */
  fullCookieJar?: boolean;
}

/** Collection sync and sharing preferences (ADR 0047). */
export interface CollectionSyncSettings {
  /** Master opt-in. Off by default; the `collections.sync` kill switch can still veto it. */
  enabled: boolean;
}

export const DEFAULT_COLLECTION_SYNC_SETTINGS: CollectionSyncSettings = { enabled: false };

/** How unknown gRPC request fields are handled. Absent = `warn`. */
export type GrpcUnknownFieldsMode = 'warn' | 'block' | 'off';

/**
 * Config for the LLM-as-judge backing `rs.judge(...)` in test scripts.
 * Consumed by `makeRendererJudge` in `src/lib/shared/judgeBridge.ts`.
 */
export interface JudgeSettings {
  enabled: boolean;
  provider: Provider;
  model: string;
  /** SecretRef handle id for the provider API key (absent for keyless local runtimes). */
  apiKeyHandleId?: string;
  /** Base URL override; required by the IPC for local providers (ollama/openai-compatible). */
  baseUrl?: string;
  /** Redact the candidate output before sending it to the judge LLM. Default true. */
  redactBeforeJudge: boolean;
}

/**
 * Single source of truth for the default judge config. Referenced by the
 * settings-store default, its `updateJudge` fallback (pre-judge persisted state
 * lacks the field), and the settings UI. Off by default; redact-before-judge ON
 * (don't ship raw API responses to a cloud LLM unprompted).
 */
export const DEFAULT_JUDGE_SETTINGS: JudgeSettings = {
  enabled: false,
  provider: 'openai',
  model: '',
  redactBeforeJudge: true,
};

export interface AutoUpdateSettings {
  autoDownload: boolean;
  channel: 'stable' | 'beta';
}

/** Single source of truth for the default auto-updater preferences. */
export const DEFAULT_AUTO_UPDATE_SETTINGS: AutoUpdateSettings = {
  autoDownload: true,
  channel: 'stable',
};

export type SpatialAccent = '#2e91ff' | '#7c5cff' | '#22c55e' | '#f59e0b' | '#ef4444' | '#06b6d4';

export const SPATIAL_ACCENT_PRESETS: ReadonlyArray<SpatialAccent> = [
  '#2e91ff',
  '#7c5cff',
  '#22c55e',
  '#f59e0b',
  '#ef4444',
  '#06b6d4',
];

// Alias for backwards compatibility and clarity
export type GlobalSettings = AppSettings;

export type ActivePanel = 'collections' | 'history' | 'workflows' | 'runs';
