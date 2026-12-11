/**
 * `/api/share` — opt-in, end-to-end encrypted share links (ADR 0047 phase 3).
 *
 *   POST   /api/share       authenticated; body `{ envelope, ttl }`; 201 `{ id, deleteToken, expiresAt }`
 *   GET    /api/share/:id   public (no proxy credential); the stored envelope JSON
 *   DELETE /api/share/:id   authenticated + `X-Restura-Delete-Token`
 *
 * The server stores ciphertext and `ShareMeta` only: never a key (it lives in
 * the URL fragment), never the delete token (SHA-256 only), never an IP.
 * No store (self-host without SHARE_ENABLED, Cloudflare without SHARE_BUCKET)
 * or the `collections.sync` kill switch off → 501.
 */
import { COLLECTION_SYNC_FLAG } from '@shared/feature-flags-types';
import { sha256Hex } from '@shared/protocol/crypto-utils';
import { buildBucketKey } from '@shared/protocol/rate-limiter';
import {
  MAX_SHARE_CIPHERTEXT_BYTES,
  SHARE_DELETE_TOKEN_HEADER,
  SHARE_MAX_REQUEST_BYTES,
  SHARE_NOT_ENABLED_ERROR,
  SHARE_TOMBSTONE_MS,
  SHARE_TTL_VALUES,
  SHARE_TTLS,
  type ShareCreateResponse,
  type ShareTtl,
} from '@shared/share/contract';
import { SHARE_ID_PATTERN } from '@shared/share/url';
import { base64UrlEncode, parseEnvelope } from '@shared/sync/crypto';
import type { Context } from 'hono';
import { z } from 'zod';
import type { AppDeps, ShareStore } from '../adapters';
import type { Env } from '../env';
import { R2ShareStore } from '../shared/share-store';
import { timingSafeEqual } from '../shared/timing-safe-equal';
import { parseJsonBody } from '../shared/validate-body';
import { isFeatureFlagOn } from './feature-flags';

type ShareContext = Context<{ Bindings: Env }>;

/** Path prefix whose GETs skip proxy auth (see `proxyAuthMiddleware`). */
export const PUBLIC_SHARE_GET_PREFIX = '/api/share/';

export function isPublicShareRead(method: string, path: string): boolean {
  return (
    (method === 'GET' || method === 'HEAD') &&
    path.startsWith(PUBLIC_SHARE_GET_PREFIX) &&
    path.length > PUBLIC_SHARE_GET_PREFIX.length
  );
}

/* ------------------------- create rate limit (ADR 0042) ------------------------ */

export const SHARE_CREATE_LIMIT = 10;
export const SHARE_CREATE_WINDOW_MS = 60 * 60 * 1000;

// Per-isolate sliding window keyed by the same principal as the shared
// limiter (`buildBucketKey`: auth principal, else client IP — the key lives
// only in memory and is never written to the store). The Cloudflare
// rate-limit binding only expresses 10 s / 60 s periods, so an hourly budget
// cannot use it; on Workers this is per isolate (documented in the docs page).
const createLog = new Map<string, number[]>();

// Optional global budget (SHARE_MAX_CREATES_PER_DAY): one counter per process /
// isolate, reset at UTC midnight. A cheap abuse cap for public deployments, not
// an exact distributed quota.
let daily = { day: '', count: 0 };

export function resetShareCreateLimiter(): void {
  createLog.clear();
  daily = { day: '', count: 0 };
}

/** True when the daily budget is spent; otherwise counts this create. */
function dailyQuotaExceeded(c: ShareContext, now: number): boolean {
  const max = Number(c.env?.SHARE_MAX_CREATES_PER_DAY);
  if (!Number.isInteger(max) || max <= 0) return false;
  const day = new Date(now).toISOString().slice(0, 10);
  if (daily.day !== day) daily = { day, count: 0 };
  if (daily.count >= max) return true;
  daily.count++;
  return false;
}

/** Give back a daily slot counted at `now` whose create did not happen. */
function releaseDailySlot(c: ShareContext, now: number): void {
  const max = Number(c.env?.SHARE_MAX_CREATES_PER_DAY);
  if (!Number.isInteger(max) || max <= 0) return;
  if (daily.day === new Date(now).toISOString().slice(0, 10) && daily.count > 0) daily.count--;
}

const createKey = (c: ShareContext) => `share-create:${buildBucketKey(c)}`;

/** Give back the hourly slot `takeCreateSlot` recorded at `now`. */
function releaseCreateSlot(c: ShareContext, now: number): void {
  const key = createKey(c);
  const times = createLog.get(key);
  const index = times?.lastIndexOf(now) ?? -1;
  if (!times || index < 0) return;
  times.splice(index, 1);
  if (times.length === 0) createLog.delete(key);
}

function takeCreateSlot(c: ShareContext, now: number): number | null {
  const key = createKey(c);
  const cutoff = now - SHARE_CREATE_WINDOW_MS;
  const recent = (createLog.get(key) ?? []).filter((t) => t > cutoff);
  if (recent.length >= SHARE_CREATE_LIMIT) {
    createLog.set(key, recent);
    return Math.ceil(((recent[0] ?? now) + SHARE_CREATE_WINDOW_MS - now) / 1000);
  }
  recent.push(now);
  createLog.set(key, recent);
  if (createLog.size > 10_000) {
    for (const [k, times] of createLog) {
      if (!times.some((t) => t > cutoff)) createLog.delete(k);
    }
  }
  return null;
}

/* ---------------------------------- helpers ---------------------------------- */

const CreateSchema = z
  .object({
    envelope: z.unknown(),
    ttl: z.enum(SHARE_TTL_VALUES as [ShareTtl, ...ShareTtl[]]),
  })
  .strict();

function randomToken(bytes: number): string {
  return base64UrlEncode(crypto.getRandomValues(new Uint8Array(bytes)));
}

const notEnabled = (c: ShareContext) =>
  c.json({ error: SHARE_NOT_ENABLED_ERROR, code: 'not-enabled' }, 501);
const notFound = (c: ShareContext) => c.json({ error: 'Not Found', code: 'not-found' }, 404);
const gone = (c: ShareContext, error: string) => c.json({ error, code: 'expired' }, 410);

/* ---------------------------------- routes ---------------------------------- */

export interface ShareRoutes {
  create: (c: ShareContext) => Promise<Response>;
  read: (c: ShareContext) => Promise<Response>;
  remove: (c: ShareContext) => Promise<Response>;
}

export function createShareRoutes(
  resolveStore: (c: ShareContext) => ShareStore | undefined,
  isEnabled: () => boolean = () => isFeatureFlagOn(COLLECTION_SYNC_FLAG)
): ShareRoutes {
  const storeFor = (c: ShareContext) => (isEnabled() ? resolveStore(c) : undefined);

  return {
    async create(c) {
      const store = storeFor(c);
      if (!store) return notEnabled(c);
      const parsed = await parseJsonBody(c.req.raw, CreateSchema, {
        maxBytes: SHARE_MAX_REQUEST_BYTES,
      });
      if (!parsed.ok) return c.json({ error: parsed.error }, parsed.status);
      let envelopeJson: string;
      try {
        // Strict: exactly {v, alg, iv, ct}. A plaintext collection cannot pass.
        const envelope = parseEnvelope(JSON.stringify(parsed.value.envelope));
        if (Math.floor((envelope.ct.length * 3) / 4) > MAX_SHARE_CIPHERTEXT_BYTES) {
          return c.json({ error: 'Shared collection is too large' }, 413);
        }
        envelopeJson = JSON.stringify(envelope);
      } catch {
        return c.json({ error: 'Body must carry an encrypted envelope' }, 400);
      }
      // Budgets are spent only by valid creates (still before storage).
      const now = Date.now();
      const retryAfter = takeCreateSlot(c, now);
      if (retryAfter !== null) {
        return c.json(
          { error: `Share limit reached: at most ${SHARE_CREATE_LIMIT} links per hour.` },
          429,
          { 'Retry-After': String(retryAfter) }
        );
      }
      if (dailyQuotaExceeded(c, now)) {
        // Refused by the server-wide cap, not by this client: keep its hour.
        releaseCreateSlot(c, now);
        return c.json({ error: 'This server has reached its daily share limit.' }, 429, {
          'Retry-After': '3600',
        });
      }
      const id = randomToken(18);
      const deleteToken = randomToken(32);
      const expiresAt = new Date(now + SHARE_TTLS[parsed.value.ttl]).toISOString();
      try {
        await store.put(id, envelopeJson, {
          size: new TextEncoder().encode(envelopeJson).length,
          createdAt: new Date(now).toISOString(),
          expiresAt,
          deleteTokenHash: await sha256Hex(deleteToken),
        });
      } catch (err) {
        // A failed write created no link, so it spends neither budget.
        releaseCreateSlot(c, now);
        releaseDailySlot(c, now);
        throw err;
      }
      const body: ShareCreateResponse = { id, deleteToken, expiresAt };
      c.header('Cache-Control', 'no-store');
      return c.json(body, 201);
    },

    async read(c) {
      const store = storeFor(c);
      if (!store) return notEnabled(c);
      const id = c.req.param('id') ?? '';
      if (!SHARE_ID_PATTERN.test(id)) return notFound(c);
      const record = await store.get(id);
      if (!record) return notFound(c);
      if (record.meta.blocked) return gone(c, 'This share is no longer available');
      const expiresAt = Date.parse(record.meta.expiresAt);
      if (expiresAt <= Date.now()) {
        // Tombstone: keep answering 410 (not 404) until the sweep window ends.
        if (expiresAt + SHARE_TOMBSTONE_MS <= Date.now()) {
          await store.delete(id).catch(() => undefined);
        }
        return gone(c, 'This share has expired');
      }
      return c.body(record.envelope, 200, {
        'Content-Type': 'application/json; charset=utf-8',
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-store',
      });
    },

    async remove(c) {
      const store = storeFor(c);
      if (!store) return notEnabled(c);
      const token = c.req.header(SHARE_DELETE_TOKEN_HEADER);
      if (!token) return c.json({ error: `${SHARE_DELETE_TOKEN_HEADER} is required` }, 401);
      const id = c.req.param('id') ?? '';
      if (!SHARE_ID_PATTERN.test(id)) return notFound(c);
      const record = await store.get(id);
      if (!record) return notFound(c);
      if (!timingSafeEqual(await sha256Hex(token), record.meta.deleteTokenHash)) {
        return c.json({ error: 'Invalid delete token' }, 403);
      }
      await store.delete(id);
      return c.body(null, 204);
    },
  };
}

/** Injected store (self-host) else an R2 store from `env.SHARE_BUCKET` (Cloudflare). */
export function shareRoutesFor(deps: AppDeps): ShareRoutes {
  return createShareRoutes((c) => {
    if (deps.shareStore) return deps.shareStore;
    return c.env?.SHARE_BUCKET ? new R2ShareStore(c.env.SHARE_BUCKET) : undefined;
  });
}
