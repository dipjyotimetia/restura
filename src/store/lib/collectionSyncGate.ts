/**
 * Renderer → main push of the collection sync gate (ADR 0047).
 *
 * Desktop main keeps its own copy of { optIn, flag } (closed by default) and
 * refuses folder sync, git Sync and bucket sync while it is closed. Main cannot
 * read the renderer's settings or flags, so this pushes them: once settings
 * have hydrated and flags have loaded (or the flag wait ran out: flags fail
 * open), then again on every change.
 *
 * After a change has been pushed, `onGateChange` re-applies folder sync.
 * Folder-sync startup awaits `whenCollectionSyncGateReady()` before asking main
 * to enable anything, so the default-closed gate never races restore.
 * On web and self-host there is no main process: this is a no-op.
 */

import {
  COLLECTION_SYNC_FLAG,
  fetchFlags,
  getFlag,
  subscribeFlags,
} from '@/lib/shared/feature-flags';
import { useSettingsStore } from '../useSettingsStore';
import { isCollectionSyncOptedIn } from './collectionSyncAllowed';

export interface CollectionSyncGateState {
  optIn: boolean;
  flag: boolean;
}

export interface CollectionSyncGateDeps {
  /** The desktop bridge; null where there is no main process. */
  setGate: ((state: CollectionSyncGateState) => Promise<unknown>) | null;
  waitForSettings: () => Promise<void>;
  waitForFlags: () => Promise<unknown>;
  readOptIn: () => boolean;
  readFlag: () => boolean;
  subscribeOptIn: (listener: () => void) => () => void;
  subscribeFlags: (listener: () => void) => () => void;
}

/** How long startup waits for /api/feature-flags before pushing the fail-open value. */
export const FLAG_WAIT_MS = 3000;

function waitForSettingsHydration(): Promise<void> {
  const persist = useSettingsStore.persist;
  if (!persist || persist.hasHydrated()) return Promise.resolve();
  return new Promise((resolve) => {
    const unsubscribe = persist.onFinishHydration(() => {
      unsubscribe();
      resolve();
    });
    // Hydration may have finished between the check and the subscription.
    if (persist.hasHydrated()) {
      unsubscribe();
      resolve();
    }
  });
}

function defaultDeps(): CollectionSyncGateDeps {
  const bridge =
    typeof window !== 'undefined' ? window.electron?.collections?.setSyncGate : undefined;
  const readOptIn = () => isCollectionSyncOptedIn();
  return {
    setGate: bridge ? (state) => bridge(state) : null,
    waitForSettings: waitForSettingsHydration,
    waitForFlags: fetchFlags,
    readOptIn,
    readFlag: () => getFlag(COLLECTION_SYNC_FLAG),
    subscribeOptIn: (listener) =>
      useSettingsStore.subscribe((state, previous) => {
        if (
          isCollectionSyncOptedIn(state.settings) !== isCollectionSyncOptedIn(previous.settings)
        ) {
          listener();
        }
      }),
    subscribeFlags,
  };
}

/** Settles once main has answered the latest push (resolved at once when none is running). */
let ready: Promise<void> = Promise.resolve();

export function whenCollectionSyncGateReady(): Promise<void> {
  return ready;
}

export interface StartCollectionSyncGateOptions {
  deps?: Partial<CollectionSyncGateDeps>;
  /**
   * Runs once main has answered a push that changed the opt-in or the kill
   * switch (not the startup push): re-applies folder sync. The opt-in can
   * change outside the Settings toggle (a settings restore or import), so the
   * toggle itself does not re-apply.
   */
  onGateChange?: () => void;
  flagWaitMs?: number;
  /** First retry delay after a rejected push; doubles per try. */
  pushRetryDelayMs?: number;
}

/** Tries per push: a rejected push (rate limit, IPC error) is retried, boundedly. */
export const MAX_GATE_PUSH_ATTEMPTS = 3;
const GATE_PUSH_RETRY_MS = 250;

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Start pushing the gate. Call once at app start (desktop); returns a stop
 * function. A rejected push is retried (MAX_GATE_PUSH_ATTEMPTS tries, short
 * doubling backoff). If every try fails, the state is not remembered as sent,
 * so the next settings or flag event pushes it again. It never blocks startup:
 * main keeps its previous gate (closed at launch) and the renderer's own checks
 * still apply.
 */
export function startCollectionSyncGateSync(
  options: StartCollectionSyncGateOptions = {}
): () => void {
  const deps: CollectionSyncGateDeps = { ...defaultDeps(), ...options.deps };
  const { setGate } = deps;
  if (!setGate) {
    ready = Promise.resolve();
    return () => undefined;
  }

  let stopped = false;
  let started = false;
  // Pushes run one after another, so main sees them in order.
  let chain: Promise<void> = Promise.resolve();
  /** The latest state sent (or being sent); cleared when main never confirmed it. */
  let last: CollectionSyncGateState | null = null;
  let pushedBefore = false;
  const retryMs = options.pushRetryDelayMs ?? GATE_PUSH_RETRY_MS;

  const send = async (state: CollectionSyncGateState): Promise<boolean> => {
    for (let attempt = 0; attempt < MAX_GATE_PUSH_ATTEMPTS; attempt++) {
      if (stopped) return false;
      try {
        await setGate(state);
        return true;
      } catch {
        if (attempt < MAX_GATE_PUSH_ATTEMPTS - 1) await delay(retryMs * 2 ** attempt);
      }
    }
    return false;
  };

  const push = (): Promise<void> => {
    const next = { optIn: deps.readOptIn(), flag: deps.readFlag() };
    if (last && last.optIn === next.optIn && last.flag === next.flag) return chain;
    const changed = pushedBefore;
    pushedBefore = true;
    last = next;
    chain = chain
      .then(() => send(next))
      .then((confirmed) => {
        // Unconfirmed: forget it, so the next event re-sends it.
        if (!confirmed && last === next) last = null;
        if (changed && !stopped) options.onGateChange?.();
      });
    // `ready` now means "main has answered the latest push".
    ready = chain;
    return chain;
  };

  const onChange = () => {
    if (started && !stopped) void push();
  };
  const unsubscribeOptIn = deps.subscribeOptIn(onChange);
  const unsubscribeFlags = deps.subscribeFlags(onChange);

  const flagWait = new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, options.flagWaitMs ?? FLAG_WAIT_MS);
    void Promise.resolve(deps.waitForFlags())
      .catch(() => undefined)
      .then(() => {
        clearTimeout(timer);
        resolve();
      });
  });
  // `ready` covers startup too: anything that awaits it waits for the first push.
  ready = deps
    .waitForSettings()
    .then(() => flagWait)
    .then(() => {
      if (stopped) return;
      started = true;
      return push();
    });

  return () => {
    stopped = true;
    unsubscribeOptIn();
    unsubscribeFlags();
  };
}
