import { create } from 'zustand';
import type { DownloadProgress } from '@/lib/shared/transport';

/** Numbers a load test is set up with. */
export interface LoadTestSetup {
  iterations: number;
  concurrency: number;
}

/**
 * Transient, non-persisted UI state shared across components that don't have a
 * parent/child relationship — e.g. the command palette triggering a dialog that
 * is owned by a deeply-nested feature component. Keep this small; persisted or
 * domain state belongs in its own store.
 */
interface UiState {
  /** Opens the HTTP code-generator dialog (owned by RequestBuilder). */
  codeGenOpen: boolean;
  setCodeGenOpen: (open: boolean) => void;
  /** Opens the load-test dialog for the active HTTP request (owned by RequestBuilder). */
  loadTestOpen: boolean;
  /** `setup` fills the dialog in, for running an earlier test again. */
  loadTestSetup: LoadTestSetup | null;
  setLoadTestOpen: (open: boolean, setup?: LoadTestSetup) => void;
  /**
   * Requests in flight, keyed by the tab that sent them — drives the response
   * panel's elapsed timer and Cancel button. Loading is per tab, so two tabs
   * can be in flight at once; send paths set their entry and clear it when done.
   */
  inFlightByTab: Readonly<Record<string, InFlightRequest>>;
  setInFlight: (inFlight: InFlightRequest) => void;
  /** Progress of the tab's download; ignored once the send is over. */
  setDownloadProgress: (tabId: string, download: DownloadProgress) => void;
  /** Drop the tab's entry (no-op when it has none). */
  clearInFlight: (tabId: string) => void;
}

export interface InFlightRequest {
  tabId: string;
  startedAt: number;
  cancel: () => void;
  /** Set while "Send and download" has an answer and is saving it. */
  download?: DownloadProgress;
}

export const useUiStore = create<UiState>((set) => ({
  codeGenOpen: false,
  setCodeGenOpen: (open) => set({ codeGenOpen: open }),
  loadTestOpen: false,
  loadTestSetup: null,
  setLoadTestOpen: (open, setup) => set({ loadTestOpen: open, loadTestSetup: setup ?? null }),
  inFlightByTab: {},
  setInFlight: (inFlight) =>
    set((state) => ({ inFlightByTab: { ...state.inFlightByTab, [inFlight.tabId]: inFlight } })),
  setDownloadProgress: (tabId, download) =>
    set((state) => {
      const current = state.inFlightByTab[tabId];
      if (!current) return state;
      return { inFlightByTab: { ...state.inFlightByTab, [tabId]: { ...current, download } } };
    }),
  clearInFlight: (tabId) =>
    set((state) => {
      if (!(tabId in state.inFlightByTab)) return state;
      const { [tabId]: _removed, ...rest } = state.inFlightByTab;
      return { inFlightByTab: rest };
    }),
}));
