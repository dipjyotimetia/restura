import { create } from 'zustand';
import type { MockServerStatus } from '@/types';

/**
 * Tracks the desktop mock server's running state in the renderer. The server
 * itself lives in the Electron main process (`mock-server-handler.ts`); this
 * store mirrors its status so the UI can show "running on :PORT" and offer
 * start/stop. Not persisted — the server doesn't survive an app restart.
 */
/** `stub`: a placeholder answer, because no response is recorded. */
type MockRouteSummary = { method: string; path: string; stub?: true };

interface MockState {
  status: MockServerStatus;
  /** Lightweight summary of the served routes, for the Runs panel. */
  routes: MockRouteSummary[];
  setStatus: (status: MockServerStatus) => void;
  setRoutes: (routes: MockRouteSummary[]) => void;
}

export const useMockStore = create<MockState>((set) => ({
  status: { running: false },
  routes: [],
  setStatus: (status) => set({ status }),
  setRoutes: (routes) => set({ routes }),
}));
