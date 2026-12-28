/**
 * Base URL for the Cloudflare Worker API.
 * In production the SPA lives on restura.dev and the Worker on api.restura.dev
 * (set via VITE_WORKER_URL at build time), so we need an absolute origin. In
 * dev both run together via Miniflare so the origin is empty.
 */
export function workerBaseUrl(): string {
  return import.meta.env.VITE_WORKER_URL ?? '';
}

/**
 * Optional auth header for deployments that protect the Worker proxy.
 * Public hosted builds should prefer Cloudflare Access over embedding a token.
 */
export function workerAuthHeaders(): Record<string, string> {
  const token = import.meta.env.VITE_WORKER_PROXY_TOKEN;
  return token ? { 'X-Restura-Proxy-Token': token } : {};
}

import type { ElectronAPI } from '../../../electron/types/electron-api';
import { takeDeferredCommand } from './deferredCommand';
import { commitPendingDrafts } from './pendingDrafts';

export function isElectron(): boolean {
  if (typeof window === 'undefined') {
    return false;
  }
  return window.electron?.isElectron === true;
}

export function getElectronAPI(): ElectronAPI | null {
  if (typeof window === 'undefined') {
    return null;
  }
  return window.electron ?? null;
}

export function getPlatform(): 'darwin' | 'win32' | 'linux' | 'web' {
  if (!isElectron()) {
    return 'web';
  }
  const api = getElectronAPI();
  if (api?.platform) {
    return api.platform as 'darwin' | 'win32' | 'linux';
  }
  return 'web';
}

export function isMac(): boolean {
  return getPlatform() === 'darwin';
}

/**
 * True when the browser runs on an Apple OS. `isMac()` only reports the
 * Electron platform, so web callers that care about Cmd vs Ctrl need this too.
 * Uses User-Agent Client Hints where available and falls back to the UA
 * string, since `navigator.platform` is deprecated and `userAgentData` is
 * Chromium-only.
 */
export function isAppleBrowser(): boolean {
  if (typeof navigator === 'undefined' || navigator === null) return false;
  const nav = navigator as Navigator & { userAgentData?: { platform?: string } };
  const hint = nav.userAgentData?.platform;
  if (hint) return /mac|ios/i.test(hint);
  return /mac|iphone|ipad/i.test(nav.userAgent ?? '');
}

export async function getAppVersion(): Promise<string> {
  const api = getElectronAPI();
  if (!api) {
    return import.meta.env.VITE_APP_VERSION || '0.1.0';
  }
  return api.app.getVersion();
}

export async function openExternalUrl(url: string): Promise<void> {
  const api = getElectronAPI();
  if (api) {
    await api.shell.openExternal(url);
  } else {
    window.open(url, '_blank', 'noopener,noreferrer');
  }
}

export function onMenuEvent(event: string, callback: (...args: unknown[]) => void): () => void {
  const api = getElectronAPI();
  if (!api) {
    return () => {};
  }
  // Given on a screen that could not run it; see AiLabShortcuts.
  if (takeDeferredCommand(event)) queueMicrotask(callback);
  return api.on(event, (...args) => {
    // A menu item's accelerator leaves focus, and what is typed there, where it was.
    commitPendingDrafts();
    callback(...args);
  });
}
