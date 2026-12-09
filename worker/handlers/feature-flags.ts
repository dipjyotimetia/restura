/**
 * `GET /api/feature-flags` — public, unauthenticated kill-switch endpoint
 * (Gap #7). Renderer fetches once at boot, caches in memory, gates each
 * protocol's UI based on the response. Fails open if unreachable (a Worker
 * outage should never disable the desktop app's local capabilities).
 *
 * v1: hardcoded JSON. v2 (not in this rollout): KV-backed with a tiny admin
 * UI. Bump `version` when the flag shape changes to invalidate stale caches.
 */

import { COLLECTION_SYNC_FLAG, type FeatureFlags } from '@shared/feature-flags-types';
import type { Context } from 'hono';
import type { Env } from '../env';

export type { FeatureFlags };

const FLAGS: FeatureFlags = {
  version: 1,
  asOf: '2026-05-20T00:00:00Z',
  flags: {
    'protocol.http': true,
    'protocol.grpc': true,
    'protocol.graphql': true,
    'protocol.websocket': true,
    'protocol.sse': true,
    'protocol.mcp': true,
    'protocol.kafka': true,
    'protocol.mqtt': true,
    'protocol.socketio': true,
    [COLLECTION_SYNC_FLAG]: true,
  },
};

/** Server-side check of a kill switch (fail-open for unknown names, like the renderer). */
export function isFeatureFlagEnabled(name: string): boolean {
  return FLAGS.flags[name] !== false;
}

export async function featureFlags(c: Context<{ Bindings: Env }>): Promise<Response> {
  // Cache for 5 minutes at the edge to keep cold-isolate latency negligible.
  c.header('Cache-Control', 'public, max-age=300, s-maxage=300');
  return c.json(FLAGS);
}
