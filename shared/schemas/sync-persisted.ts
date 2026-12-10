/**
 * Shapes of bucket sync state persisted between runs (ADR 0047): the renderer's
 * `restura-sync-bases` Dexie rows (web bases and bindings; notices on every
 * platform) and desktop main's `s3-sync/bindings.json` and `base/<id>.json`.
 * Each is checked on read: a row or file that fails is skipped (logged by
 * shape only, never values), so a corrupted or hand-edited store cannot feed
 * the merge engine or the signer.
 */
import { z } from 'zod';

/** `SyncBase` (shared/sync/engine.ts): layout path → last-synced content. */
export const SyncBaseSchema = z.record(
  z.string(),
  z.object({ sha256: z.string(), content: z.string() }).strict()
);

/** `S3SyncBindingInfo` (shared/sync/s3/ipc-types.ts): no secret fields. */
export const S3SyncBindingInfoSchema = z.object({
  collectionId: z.string().min(1),
  endpoint: z.string().min(1),
  region: z.string().min(1),
  bucket: z.string().min(1),
  prefix: z.string(),
  addressing: z.enum(['path', 'virtual']),
  accessKeyId: z.string().min(1),
  encrypt: z.boolean(),
  lastSyncedAt: z.string().optional(),
  lastSyncedEtag: z.string().optional(),
  lastRevision: z.number().int().nonnegative().optional(),
});

/** Desktop main's binding record: the info plus secret-handle ids (never values). */
export const S3SyncBindingRecordSchema = S3SyncBindingInfoSchema.extend({
  secretKeyHandle: z.string().min(1),
  sessionTokenHandle: z.string().min(1).optional(),
  passphraseHandle: z.string().min(1).optional(),
});

export const SyncBaseRowSchema = z.object({
  collectionId: z.string().min(1),
  base: SyncBaseSchema,
  updatedAt: z.string(),
});

/** `BlankedSecrets` (shared/sync/engine-reconcile.ts): ids, labels and field paths. */
export const BlankedSecretsSchema = z.object({
  itemId: z.string(),
  kind: z.enum(['item', 'folder', 'collection']),
  label: z.string(),
  fields: z.array(z.string()),
});

export const BlankedNoticeRowSchema = z.object({
  collectionId: z.string().min(1),
  entries: z.array(BlankedSecretsSchema),
});

/**
 * Zod issue codes only: safe to log. Paths are left out too, since a record
 * key can be a collection id or a request file name.
 */
export function describeIssues(error: z.ZodError): string[] {
  return [...new Set(error.issues.map((issue) => issue.code))];
}
