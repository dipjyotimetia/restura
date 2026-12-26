/**
 * Main-side collection sync gate (ADR 0047): defence in depth behind the
 * renderer's own checks. Main cannot read the renderer's settings (Dexie) or
 * its feature flags, so the renderer pushes both here over
 * `collection-sync:set-gate`, once settings have hydrated and flags have
 * loaded, and again on every change.
 *
 * This is a kill switch, not a security boundary: a compromised renderer can
 * open it. It makes sure an incident kill switch (or the user turning sync
 * off) stops sync in main even if a renderer path forgets to check.
 *
 * Closed by default: until the first push, nothing sync-related runs in main.
 */

import { ipcMain } from 'electron';
import { z } from 'zod';
import { IPC } from '../../shared/channels';
import { createKeyedRateLimiter, rateLimited } from '../ipc/ipc-rate-limiter';
import { createValidatedHandler } from '../ipc/ipc-validators';

export interface CollectionSyncGateState {
  /** settings.collectionSync.enabled: the user's opt-in (default off). */
  optIn: boolean;
  /** The collections.sync kill switch (feature flag). */
  flag: boolean;
}

/**
 * What a feature needs:
 * - 'optIn': the user's opt-in AND the kill switch (folder sync, bucket sync).
 * - 'flag': the kill switch only (git Sync, which needs no opt-in).
 */
export type CollectionSyncRequirement = 'optIn' | 'flag';

/** Stable error code for a refusal (git IPC results carry it as `code`). */
export const COLLECTION_SYNC_OFF_CODE = 'sync-disabled';

const OFF_MESSAGES: Record<CollectionSyncRequirement, string> = {
  optIn:
    'Collection sync is turned off. Turn it on in Settings → General → Collection sync and sharing.',
  flag: 'Collection sync is turned off for now. Try again later.',
};

export class CollectionSyncDisabledError extends Error {
  readonly code = COLLECTION_SYNC_OFF_CODE;
  constructor(message: string) {
    super(message);
    this.name = 'CollectionSyncDisabledError';
  }
}

const CLOSED: CollectionSyncGateState = { optIn: false, flag: false };
let state: CollectionSyncGateState = { ...CLOSED };
const closeListeners = new Set<() => void>();

export function getCollectionSyncGate(): CollectionSyncGateState {
  return { ...state };
}

export function isCollectionSyncAllowed(requirement: CollectionSyncRequirement): boolean {
  return requirement === 'flag' ? state.flag : state.optIn && state.flag;
}

/** The message a refusal shows, naming the fix the user can make. */
export function collectionSyncOffMessage(requirement: CollectionSyncRequirement): string {
  // With the opt-in on, only the kill switch can be the reason.
  return requirement === 'optIn' && state.optIn ? OFF_MESSAGES.flag : OFF_MESSAGES[requirement];
}

/** Throws `CollectionSyncDisabledError` unless `requirement` is met. */
export function assertCollectionSyncAllowed(requirement: CollectionSyncRequirement): void {
  if (!isCollectionSyncAllowed(requirement)) {
    throw new CollectionSyncDisabledError(collectionSyncOffMessage(requirement));
  }
}

/** An IPC refusal result (`{ success: false, error }`) unless `requirement` is met. */
export function collectionSyncRefusal(
  requirement: CollectionSyncRequirement
): { success: false; error: string } | null {
  return isCollectionSyncAllowed(requirement)
    ? null
    : { success: false, error: collectionSyncOffMessage(requirement) };
}

/**
 * Called whenever opt-in sync ('optIn') goes from allowed to refused, so
 * running sync (folder-sync watchers, bucket sync) stops at once.
 */
export function onCollectionSyncGateClosed(listener: () => void): () => void {
  closeListeners.add(listener);
  return () => {
    closeListeners.delete(listener);
  };
}

export function setCollectionSyncGate(next: CollectionSyncGateState): void {
  const wasAllowed = isCollectionSyncAllowed('optIn');
  state = { optIn: next.optIn, flag: next.flag };
  if (wasAllowed && !isCollectionSyncAllowed('optIn')) {
    for (const listener of closeListeners) listener();
  }
}

export const CollectionSyncGateSchema = z
  .object({ optIn: z.boolean(), flag: z.boolean() })
  .strict();

// A boolean pair pushed on startup and on settings/flag changes: a handful a minute.
const gateRateLimiter = createKeyedRateLimiter(60, 60_000);

export function registerCollectionSyncGateIPC(): void {
  ipcMain.handle(
    IPC.collectionSync.setGate,
    rateLimited(
      gateRateLimiter,
      // Synchronous body: the gate is set before any later invoke is handled.
      createValidatedHandler(
        IPC.collectionSync.setGate,
        CollectionSyncGateSchema,
        (next): { ok: true } => {
          setCollectionSyncGate(next);
          return { ok: true };
        }
      )
    )
  );
}

export function unregisterCollectionSyncGateIPC(): void {
  ipcMain.removeHandler(IPC.collectionSync.setGate);
}

/** Closes the gate without notifying listeners (they are module-level subscriptions). */
export function __resetCollectionSyncGateForTests(): void {
  state = { ...CLOSED };
}
