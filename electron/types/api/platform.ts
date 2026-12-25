export interface ElectronDialogAPI {
  openFile: (options?: {
    title?: string;
    defaultPath?: string;
    filters?: Array<{ name: string; extensions: string[] }>;
    properties?: Array<'openFile' | 'openDirectory' | 'multiSelections'>;
  }) => Promise<{
    canceled: boolean;
    filePaths: string[];
  }>;

  saveFile: (options?: {
    title?: string;
    defaultPath?: string;
    filters?: Array<{ name: string; extensions: string[] }>;
  }) => Promise<{
    canceled: boolean;
    filePath?: string;
  }>;
}

/** Why Save as Regression wrote nothing. Every refusal leaves no case file behind. */
export type SaveHttpRegressionRefusal =
  | 'cancelled'
  | 'receipt-expired'
  | 'folder-changed'
  | 'not-a-repository'
  | 'collection-is-repository-root'
  | 'not-an-opencollection'
  | 'unsafe-destination'
  | 'different-case-exists'
  | 'write-failed';

export type SaveHttpRegressionResult =
  | { ok: true; outcome: 'written' | 'duplicate'; file: string }
  | { ok: false; reason: SaveHttpRegressionRefusal };

export interface ElectronFSAPI {
  /** Main confirms the folder and the exact file natively, then writes once. */
  saveHttpRegression: (input: {
    collectionDirectory: string;
    /** Folder names and the request name inside the collection. */
    requestPath: string[];
    token: string;
    expectedStatus: number;
  }) => Promise<SaveHttpRegressionResult>;

  readFile: (filePath: string) => Promise<{
    success: boolean;
    content?: string;
    error?: string;
  }>;

  writeFile: (
    filePath: string,
    content: string
  ) => Promise<{
    success: boolean;
    error?: string;
  }>;
}

export interface ElectronAppAPI {
  // Keep in sync with AppPathNameSchema in electron/main/ipc/ipc-validators.ts.
  getPath: (
    name:
      | 'home'
      | 'appData'
      | 'userData'
      | 'sessionData'
      | 'cache'
      | 'temp'
      | 'exe'
      | 'module'
      | 'desktop'
      | 'documents'
      | 'downloads'
      | 'music'
      | 'pictures'
      | 'videos'
      | 'recent'
      | 'logs'
      | 'crashDumps'
  ) => Promise<string>;
  getVersion: () => Promise<string>;
  checkForUpdates: () => Promise<{
    updateAvailable: boolean;
    version?: string;
    message?: string;
    error?: string;
  }>;
}

export interface ElectronShellAPI {
  openExternal: (url: string) => Promise<void>;
}

/**
 * Auto-updater state pushed main→renderer over EVENT.updaterStatus. Single
 * discriminated shape keyed on `state` — maps to one renderer state machine.
 */
export type UpdaterErrorPhase = 'check' | 'download' | 'validation' | 'install';

export interface UpdaterStatus {
  state:
    | 'idle'
    | 'checking'
    | 'not-available'
    | 'available'
    | 'downloading'
    | 'validating'
    | 'downloaded'
    | 'installing'
    | 'error';
  /** Present while an update version is known. */
  version?: string;
  /** Download completion 0–100, present for `downloading`. */
  percent?: number;
  /** Human-readable detail for `error` / `not-available`. */
  message?: string;
  /** Safe lifecycle classification for `error`. */
  phase?: UpdaterErrorPhase;
}

export interface ElectronUpdaterAPI {
  check: () => Promise<{
    updateAvailable: boolean;
    version?: string;
    message?: string;
    error?: string;
  }>;
  getStatus: () => Promise<UpdaterStatus>;
  download: () => Promise<{ ok: boolean; error?: string }>;
  cancel: () => Promise<{ ok: boolean }>;
  restart: () => Promise<void>;
  setConfig: (config: { autoDownload: boolean; channel: 'stable' | 'beta' }) => Promise<void>;
  /** Subscribe to status pushes; returns an unsubscribe fn (mirrors ai.onChunk). */
  onStatus: (callback: (status: UpdaterStatus) => void) => () => void;
}

export interface ElectronWindowAPI {
  minimize: () => void;
  maximize: () => void;
  close: () => void;
  openNew: () => Promise<void>;
}

/** What the renderer found when it opened its database. */
export type SavedDataReport = { status: 'open'; rows: number } | { status: 'unopenable' };

export interface SavedDataProblem {
  /**
   * `unopenable`: the database is there but cannot be opened. `lost`: it held
   * data before and is empty now; the damaged files were moved to `folder`.
   */
  kind: 'unopenable' | 'lost';
  folder: string;
  /** When the copy that can be restored was made; absent when there is none. */
  copyMadeAt?: string;
}

/** An encrypted store file that could not be read and was replaced by an empty one. */
export interface SavedDataResetFile {
  store: string;
  keptAs: string;
}

export interface ElectronSavedDataAPI {
  /** Tell main what was found; answers with the problem to show, if any. */
  report: (
    report: SavedDataReport
  ) => Promise<{ problem: SavedDataProblem | null; optedOutOfErrorReports: boolean }>;
  dismiss: () => Promise<void>;
  /** Restart the app with the good copy, or with an empty database. Keeps the damaged one. */
  restart: (choice: 'restore' | 'start-empty') => Promise<void>;
  /** Delete every kept copy (part of "Clear all data"). */
  deleteCopies: () => Promise<void>;
  resetFiles: () => Promise<{ folder: string; files: SavedDataResetFile[] }>;
  onFileReset: (callback: () => void) => () => void;
}

/**
 * Quit handshake (main → renderer → main). Before the app quits or the last
 * window closes, main asks each window to flush persistence and report its
 * unsaved folder-backed collections (`flush`); after the user's choice it asks
 * the windows holding them to `save` or `discard`.
 */
export type QuitRequestPhase = 'flush' | 'save' | 'discard';

export interface QuitRequest {
  requestId: string;
  phase: QuitRequestPhase;
}

export interface UnsavedFolderCollection {
  /** 'editor': an open editor's draft (a workflow), kept only in its window. Default 'folder'. */
  kind?: 'folder' | 'editor';
  collectionId: string;
  name: string;
  directoryPath: string;
}

export interface QuitReply {
  requestId: string;
  /** False when a save failed (see `failures`) or the flush threw. */
  ok: boolean;
  /** Folder-backed collections still not on disk after this phase. */
  unsaved: UnsavedFolderCollection[];
  /** `save` phase: collections that could not be saved, with why. */
  failures?: Array<{ name: string; error: string }>;
}

export interface ElectronQuitAPI {
  /** Answer main's quit requests with `reply`; returns an unsubscribe fn. */
  onRequest: (callback: (request: QuitRequest) => void) => () => void;
  reply: (reply: QuitReply) => Promise<{ ok: true }>;
}
