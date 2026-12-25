// Canonical renderer-facing Electron API, composed from domain-owned type modules.
// The preload object must satisfy this interface, so IPC surface drift remains a
// compile-time error in both the renderer and Electron main projects.

import type { ElectronS3SyncAPI } from '@shared/sync/s3/ipc-types';
import type { ElectronCollectionsAPI } from './api/collections';
import type {
  ElectronAiAPI,
  ElectronAiLabAPI,
  ElectronBugReportAPI,
  ElectronCaptureAPI,
  ElectronDeepLinkAPI,
  ElectronExternalSecretsAPI,
  ElectronGitAPI,
  ElectronKeychainAPI,
  ElectronLogAPI,
  ElectronMcpControlAPI,
  ElectronMockAPI,
  ElectronNotificationAPI,
  ElectronOwsWorkspaceAPI,
  ElectronSecretsAPI,
  ElectronSecurityAPI,
  ElectronStoreAPI,
  ElectronTelemetryAPI,
  ElectronVaultAPI,
} from './api/integrations';
import type {
  ElectronAppAPI,
  ElectronDialogAPI,
  ElectronFSAPI,
  ElectronQuitAPI,
  ElectronSavedDataAPI,
  ElectronShellAPI,
  ElectronUpdaterAPI,
  ElectronWindowAPI,
} from './api/platform';
import type {
  ElectronGrpcAPI,
  ElectronHttpAPI,
  ElectronKafkaAPI,
  ElectronMcpAPI,
  ElectronMqttAPI,
  ElectronSocketIoAPI,
  ElectronSseAPI,
  ElectronWebSocketAPI,
} from './api/protocols';

export interface ElectronAPI {
  platform: NodeJS.Platform;
  isElectron: boolean;
  dialog: ElectronDialogAPI;
  fs: ElectronFSAPI;
  app: ElectronAppAPI;
  updater: ElectronUpdaterAPI;
  shell: ElectronShellAPI;
  window: ElectronWindowAPI;
  quit: ElectronQuitAPI;
  savedData: ElectronSavedDataAPI;
  http: ElectronHttpAPI;
  grpc: ElectronGrpcAPI;
  websocket: ElectronWebSocketAPI;
  socketio: ElectronSocketIoAPI;
  sse: ElectronSseAPI;
  mcp: ElectronMcpAPI;
  kafka: ElectronKafkaAPI;
  mqtt: ElectronMqttAPI;
  notification: ElectronNotificationAPI;
  store: ElectronStoreAPI;
  git: ElectronGitAPI;
  mock: ElectronMockAPI;
  capture: ElectronCaptureAPI;
  mcpControl: ElectronMcpControlAPI;
  deepLinks: ElectronDeepLinkAPI;
  secrets: ElectronSecretsAPI;
  externalSecrets: ElectronExternalSecretsAPI;
  vault: ElectronVaultAPI;
  ai: ElectronAiAPI;
  aiLab: ElectronAiLabAPI;
  log: ElectronLogAPI;
  keychain: ElectronKeychainAPI;
  collections: ElectronCollectionsAPI;
  owsWorkspace: ElectronOwsWorkspaceAPI;
  s3Sync: ElectronS3SyncAPI;
  bugReport: ElectronBugReportAPI;
  telemetry: ElectronTelemetryAPI;
  security: ElectronSecurityAPI;
  on: (channel: string, callback: (...args: unknown[]) => void) => () => void;
}

declare global {
  interface Window {
    electron?: ElectronAPI;
  }
}

export * from './api/integrations';
export * from './api/platform';
export * from './api/protocols';
