/**
 * Feature-flag (kill-switch) wire contract. Served by the Worker endpoint
 * (worker/handlers/feature-flags.ts) and consumed by the renderer client
 * (src/lib/shared/feature-flags.ts). Defined once here so the producer and
 * consumer can't drift. Bump `version` when the shape changes to invalidate
 * stale renderer caches.
 */

/**
 * Kill switch for every collection sync / share surface (ADR 0047). Users
 * still opt in through `settings.collectionSync`; this only lets an incident
 * turn the feature off. Absent = on (fail-open, like every flag).
 */
export const COLLECTION_SYNC_FLAG = 'collections.sync';

export interface FeatureFlags {
  version: number;
  asOf: string;
  flags: Record<string, boolean>;
}
