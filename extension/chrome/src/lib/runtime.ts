/**
 * Thin typed wrapper over `chrome.runtime.sendMessage` to the service worker.
 */

import { CAPTURE_SESSION_KEY } from '../background/session-store';
import {
  type CaptureRequest,
  type CaptureState,
  captureChangedSchema,
  captureStateSchema,
} from './messages';

interface WorkerResponse {
  ok: boolean;
  error?: string;
  state?: unknown;
}

export async function sendToWorker(request: CaptureRequest): Promise<CaptureState | null> {
  const res = (await chrome.runtime.sendMessage(request)) as WorkerResponse | undefined;
  if (!res?.ok) return null;
  const parsed = captureStateSchema.safeParse(res.state);
  return parsed.success ? parsed.data : null;
}

/** Start capturing the window's active tab. Returns why it failed, or null once it is running. */
export async function startCapture(): Promise<string | null> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab?.id == null) return 'no active tab';
  const request: CaptureRequest = { type: 'capture:start', tabId: tab.id };
  const res = (await chrome.runtime.sendMessage(request)) as WorkerResponse | undefined;
  return res?.ok ? null : (res?.error ?? 'no answer from the extension');
}

/**
 * Call `listener` with the current state and again after each change. A change
 * is announced by the worker and by the storage event; reads are coalesced, so
 * a busy capture never has more than one of them under way.
 */
export function subscribeToCaptureState(listener: (state: CaptureState) => void): () => void {
  let reading = false;
  let again = false;
  let stopped = false;
  const read = async (): Promise<void> => {
    if (reading) {
      again = true;
      return;
    }
    reading = true;
    do {
      again = false;
      const state = await sendToWorker({ type: 'capture:get' }).catch(() => null);
      if (state && !stopped) listener(state);
    } while (again && !stopped);
    reading = false;
  };
  const onMessage = (message: unknown): void => {
    if (captureChangedSchema.safeParse(message).success) void read();
  };
  const onStorageChanged = (
    changes: Record<string, chrome.storage.StorageChange>,
    area: string
  ): void => {
    if (area === 'session' && CAPTURE_SESSION_KEY in changes) void read();
  };
  chrome.runtime.onMessage.addListener(onMessage);
  chrome.storage.onChanged.addListener(onStorageChanged);
  void read();
  return () => {
    stopped = true;
    chrome.runtime.onMessage.removeListener(onMessage);
    chrome.storage.onChanged.removeListener(onStorageChanged);
  };
}
