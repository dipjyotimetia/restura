/**
 * Thin typed wrapper over `chrome.runtime.sendMessage` to the service worker.
 */

import { CAPTURE_SESSION_KEY } from '../background/session-store';
import {
  type CaptureRequest,
  type CaptureState,
  captureStateSchema,
  captureStateUpdateSchema,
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

/** Start capturing a tab. Returns why it failed, or null once it is running. */
export async function startCapture(tabId: number): Promise<string | null> {
  const request: CaptureRequest = { type: 'capture:start', tabId };
  const res = (await chrome.runtime.sendMessage(request)) as WorkerResponse | undefined;
  return res?.ok ? null : (res?.error ?? 'no answer from the extension');
}

export function subscribeToCaptureState(listener: (state: CaptureState) => void): () => void {
  const onMessage = (message: unknown) => {
    const parsed = captureStateUpdateSchema.safeParse(message);
    if (parsed.success) listener(parsed.data.state);
  };
  chrome.runtime.onMessage.addListener(onMessage);
  const onStorageChanged = (
    _changes: Record<string, chrome.storage.StorageChange>,
    area: string
  ) => {
    if (area === 'session' && CAPTURE_SESSION_KEY in _changes) {
      void sendToWorker({ type: 'capture:get' }).then((state) => state && listener(state));
    }
  };
  chrome.storage.onChanged.addListener(onStorageChanged);
  return () => {
    chrome.runtime.onMessage.removeListener(onMessage);
    chrome.storage.onChanged.removeListener(onStorageChanged);
  };
}
