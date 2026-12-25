import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  applyUpdaterConfig,
  getUpdaterStatus,
  registerAutoUpdaterIPC,
  setupAutoUpdater,
} from '../auto-updater';

const updaterMock = vi.hoisted(() => {
  const listeners = new Map<string, (...args: unknown[]) => void>();
  const autoUpdater = {
    autoDownload: true,
    autoInstallOnAppQuit: true,
    allowPrerelease: false,
    allowDowngrade: false,
    _channel: null as string | null,
    get channel(): string | null {
      return this._channel;
    },
    // Mirrors electron-updater's setter: once a channel is set it can only be
    // replaced by another non-empty string, and setting one allows downgrades.
    set channel(value: string | null) {
      if (this._channel != null && (typeof value !== 'string' || value === '')) {
        throw new Error('ERR_UPDATER_INVALID_CHANNEL');
      }
      this._channel = value;
      this.allowDowngrade = true;
    },
    logger: undefined as unknown,
    on: vi.fn((event: string, listener: (...args: unknown[]) => void) => {
      listeners.set(event, listener);
      return autoUpdater;
    }),
    off: vi.fn((event: string, listener: (...args: unknown[]) => void) => {
      if (listeners.get(event) === listener) listeners.delete(event);
      return autoUpdater;
    }),
    checkForUpdates: vi.fn(),
    downloadUpdate: vi.fn(),
    quitAndInstall: vi.fn(),
  };

  return { autoUpdater, listeners };
});

const electronMock = vi.hoisted(() => {
  const nativeListeners = new Map<string, (...args: unknown[]) => void>();
  const ipcHandlers = new Map<string, (...args: unknown[]) => unknown>();
  const nativeAutoUpdater = {
    on: vi.fn((event: string, listener: (...args: unknown[]) => void) => {
      nativeListeners.set(event, listener);
      return nativeAutoUpdater;
    }),
    off: vi.fn((event: string, listener: (...args: unknown[]) => void) => {
      if (nativeListeners.get(event) === listener) nativeListeners.delete(event);
      return nativeAutoUpdater;
    }),
  };
  return { ipcHandlers, nativeAutoUpdater, nativeListeners, windows: [] as unknown[] };
});

vi.mock('electron', () => ({
  app: { getVersion: vi.fn(() => '1.0.0') },
  autoUpdater: electronMock.nativeAutoUpdater,
  BrowserWindow: { getAllWindows: vi.fn(() => electronMock.windows) },
  ipcMain: {
    handle: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
      electronMock.ipcHandlers.set(channel, handler);
    }),
  },
}));

vi.mock('electron-log/main', () => ({ default: {} }));

vi.mock('electron-updater', () => ({
  autoUpdater: updaterMock.autoUpdater,
  CancellationToken: class {
    cancelled = false;
    cancel() {
      this.cancelled = true;
    }
  },
}));

vi.mock('../../ipc/ipc-validators', () => ({
  NoInputSchema: {},
  UpdaterConfigSchema: {},
  createValidatedHandler: (_channel: string, _schema: unknown, handler: unknown) => handler,
}));

vi.mock('../../notifications', () => ({ showNativeNotification: vi.fn() }));

describe('auto-updater configuration', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    updaterMock.listeners.clear();
    electronMock.nativeListeners.clear();
    electronMock.ipcHandlers.clear();
    updaterMock.autoUpdater.quitAndInstall.mockReset();
    updaterMock.autoUpdater.autoDownload = true;
    updaterMock.autoUpdater.allowPrerelease = false;
    updaterMock.autoUpdater.allowDowngrade = true;
    updaterMock.autoUpdater.channel = 'beta';
    updaterMock.autoUpdater.checkForUpdates.mockReset();
    updaterMock.autoUpdater.downloadUpdate.mockReset();
    // Most tests drive downloads by hand; opt in to auto-download where needed.
    applyUpdaterConfig({ autoDownload: false, channel: 'stable' });
    updaterMock.listeners.get('update-not-available');
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('keeps stable updates on the default channel without allowing a downgrade', () => {
    applyUpdaterConfig({ autoDownload: false, channel: 'stable' });

    expect(updaterMock.autoUpdater.autoDownload).toBe(false);
    expect(updaterMock.autoUpdater.allowPrerelease).toBe(false);
    // beforeEach switched from beta, and a set channel cannot be cleared, so
    // stable names the default channel explicitly.
    expect(updaterMock.autoUpdater.channel).toBe('latest');
    expect(updaterMock.autoUpdater.allowDowngrade).toBe(false);
  });

  it('switches beta → stable → beta without the channel setter throwing', () => {
    expect(() => {
      applyUpdaterConfig({ autoDownload: false, channel: 'beta' });
      applyUpdaterConfig({ autoDownload: false, channel: 'stable' });
    }).not.toThrow();
    expect(updaterMock.autoUpdater.channel).toBe('latest');
    expect(updaterMock.autoUpdater.allowPrerelease).toBe(false);

    applyUpdaterConfig({ autoDownload: false, channel: 'beta' });
    expect(updaterMock.autoUpdater.channel).toBe('beta');
    expect(updaterMock.autoUpdater.allowPrerelease).toBe(true);
    expect(updaterMock.autoUpdater.allowDowngrade).toBe(false);
  });

  it('leaves an unset channel at the provider default for stable', () => {
    updaterMock.autoUpdater._channel = null;
    applyUpdaterConfig({ autoDownload: false, channel: 'stable' });
    expect(updaterMock.autoUpdater.channel).toBeNull();
  });

  it('replays an available update through the current updater status', () => {
    setupAutoUpdater(() => null, false);

    updaterMock.listeners.get('update-available')?.({ version: '1.1.0' });

    expect(getUpdaterStatus()).toEqual({ state: 'available', version: '1.1.0' });
  });

  it('waits for native macOS validation before announcing that an update is ready', () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin');
    setupAutoUpdater(() => null, false);

    updaterMock.listeners.get('update-downloaded')?.({ version: '1.1.0' });
    expect(getUpdaterStatus()).toEqual({ state: 'validating', version: '1.1.0' });

    electronMock.nativeListeners.get('update-downloaded')?.(undefined, undefined, '1.1.0');
    expect(getUpdaterStatus()).toEqual({ state: 'downloaded', version: '1.1.0' });
  });

  it('surfaces a safe validation error without leaking the native error', () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin');
    setupAutoUpdater(() => null, false);

    updaterMock.listeners.get('update-downloaded')?.({ version: '1.1.0' });
    updaterMock.listeners.get('error')?.(
      new Error('/Users/alice/private/Restura.zip failed signature validation')
    );

    expect(getUpdaterStatus()).toEqual({
      state: 'error',
      phase: 'validation',
      message: 'The update could not be verified. Try again or download it manually.',
    });
  });

  it('rejects restart before a macOS update is natively ready', async () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin');
    setupAutoUpdater(() => null, false);
    registerAutoUpdaterIPC(false);

    updaterMock.listeners.get('update-downloaded')?.({ version: '1.1.0' });
    const restart = electronMock.ipcHandlers.get('updater:restart');

    await expect(restart?.()).rejects.toThrow('Update is not ready to install');
    expect(updaterMock.autoUpdater.quitAndInstall).not.toHaveBeenCalled();
  });

  it('announces installation and restarts after native macOS readiness', async () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin');
    setupAutoUpdater(() => null, false);
    registerAutoUpdaterIPC(false);

    updaterMock.listeners.get('update-downloaded')?.({ version: '1.1.0' });
    electronMock.nativeListeners.get('update-downloaded')?.(undefined, undefined, '1.1.0');
    const restart = electronMock.ipcHandlers.get('updater:restart');
    await restart?.();

    expect(getUpdaterStatus()).toEqual({ state: 'installing', version: '1.1.0' });
    expect(updaterMock.autoUpdater.quitAndInstall).toHaveBeenCalledWith(false, true);
  });

  it('consumes install readiness so rapid restart requests cannot install twice', async () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin');
    setupAutoUpdater(() => null, false);
    registerAutoUpdaterIPC(false);

    updaterMock.listeners.get('update-downloaded')?.({ version: '1.1.0' });
    electronMock.nativeListeners.get('update-downloaded')?.();
    const restart = electronMock.ipcHandlers.get('updater:restart');

    await restart?.();
    await expect(restart?.()).rejects.toThrow('Update is not ready to install');
    expect(updaterMock.autoUpdater.quitAndInstall).toHaveBeenCalledOnce();
  });

  it('refuses a second download and a re-check while a download is in flight', async () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('linux');
    setupAutoUpdater(() => null, false);
    registerAutoUpdaterIPC(false);
    updaterMock.listeners.get('update-available')?.({ version: '1.2.0' });
    let finish: () => void = () => {};
    updaterMock.autoUpdater.downloadUpdate.mockImplementationOnce(
      () => new Promise<void>((resolve) => (finish = resolve))
    );
    updaterMock.autoUpdater.checkForUpdates.mockClear();
    const download = electronMock.ipcHandlers.get('updater:download');
    const check = electronMock.ipcHandlers.get('updater:check');

    const first = download?.();
    await expect(download?.()).resolves.toEqual({
      ok: false,
      error: 'An update download is already in progress',
    });
    await expect(check?.()).resolves.toEqual({ updateAvailable: true, version: '1.2.0' });
    expect(updaterMock.autoUpdater.checkForUpdates).not.toHaveBeenCalled();
    finish();
    await expect(first).resolves.toEqual({ ok: true });
  });

  it('uses electron-updater readiness directly on non-macOS platforms', () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('linux');
    setupAutoUpdater(() => null, false);

    updaterMock.listeners.get('update-downloaded')?.({ version: '1.1.0' });

    expect(getUpdaterStatus()).toEqual({ state: 'downloaded', version: '1.1.0' });
  });

  it('skips scheduled update checks while a downloaded update awaits restart', async () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('linux');
    setupAutoUpdater(() => null, false);
    updaterMock.listeners.get('update-downloaded')?.({ version: '1.3.0' });
    expect(getUpdaterStatus().state).toBe('downloaded');

    await vi.advanceTimersByTimeAsync(3000);
    await vi.advanceTimersByTimeAsync(6 * 60 * 60 * 1000);

    expect(updaterMock.autoUpdater.checkForUpdates).not.toHaveBeenCalled();
    expect(getUpdaterStatus()).toEqual({ state: 'downloaded', version: '1.3.0' });
  });

  it('runs the scheduled check when the pipeline is idle', async () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('linux');
    updaterMock.autoUpdater.checkForUpdates.mockResolvedValue(null);
    setupAutoUpdater(() => null, false);
    updaterMock.listeners.get('update-not-available')?.();

    await vi.advanceTimersByTimeAsync(3000);

    expect(updaterMock.autoUpdater.checkForUpdates).toHaveBeenCalledOnce();
  });

  it('owns the automatic download so Cancel can abort it', async () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('linux');
    setupAutoUpdater(() => null, false);
    registerAutoUpdaterIPC(false);
    applyUpdaterConfig({ autoDownload: true, channel: 'stable' });
    // electron-updater's own auto-download stays off; main downloads with a token.
    expect(updaterMock.autoUpdater.autoDownload).toBe(false);
    let token: { cancelled: boolean } | undefined;
    updaterMock.autoUpdater.downloadUpdate.mockImplementationOnce(
      (t: { cancelled: boolean }) =>
        new Promise<void>((_resolve, reject) => {
          token = t;
          setTimeout(() => reject(new Error('cancelled')), 10);
        })
    );

    updaterMock.listeners.get('update-available')?.({ version: '1.4.0' });
    expect(updaterMock.autoUpdater.downloadUpdate).toHaveBeenCalledOnce();
    expect(token).toBeDefined();

    const setProgressBar = vi.fn();
    electronMock.windows.push({
      isDestroyed: () => false,
      webContents: { send: vi.fn() },
      setProgressBar,
    });
    await electronMock.ipcHandlers.get('updater:cancel')?.();
    expect(token?.cancelled).toBe(true);
    await vi.advanceTimersByTimeAsync(10);
    expect(getUpdaterStatus()).toEqual({ state: 'available', version: '1.4.0' });
    // Nothing else clears the taskbar progress after a cancel.
    expect(setProgressBar).toHaveBeenLastCalledWith(-1);
    electronMock.windows.length = 0;
  });

  it('does not auto-download when the user turned auto-download off', () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('linux');
    setupAutoUpdater(() => null, false);

    updaterMock.listeners.get('update-available')?.({ version: '1.4.0' });

    expect(updaterMock.autoUpdater.downloadUpdate).not.toHaveBeenCalled();
  });

  it('says no check was made when this install has no updater', async () => {
    registerAutoUpdaterIPC(false);
    updaterMock.autoUpdater.checkForUpdates.mockResolvedValueOnce(null);
    expect(await electronMock.ipcHandlers.get('updater:check')?.()).toEqual({
      updateAvailable: false,
      message: expect.stringContaining('cannot update itself'),
    });
  });

  it('reports an update only when electron-updater says one is available', async () => {
    setupAutoUpdater(() => null, false);
    registerAutoUpdaterIPC(false);
    updaterMock.listeners.get('update-not-available')?.();
    const check = electronMock.ipcHandlers.get('updater:check');

    // An older release on the feed differs from the running 1.0.0 but is not an update.
    updaterMock.autoUpdater.checkForUpdates.mockResolvedValueOnce({
      isUpdateAvailable: false,
      updateInfo: { version: '0.9.0' },
    });
    await expect(check?.()).resolves.toEqual({ updateAvailable: false, version: '0.9.0' });

    updaterMock.autoUpdater.checkForUpdates.mockResolvedValueOnce({
      isUpdateAvailable: true,
      updateInfo: { version: '1.5.0' },
    });
    await expect(check?.()).resolves.toEqual({ updateAvailable: true, version: '1.5.0' });
  });
});
