import { z } from 'zod';

const NetworkSchema = z
  .object({ allowLocalhost: z.boolean(), allowPrivateIPs: z.boolean() })
  .strict()
  .optional();

const CollectionIdSchema = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/, 'Invalid collection id');

export const S3SyncBindSchema = z
  .object({
    collectionId: CollectionIdSchema,
    endpoint: z.string().min(1).max(512),
    region: z.string().regex(/^[a-z0-9-]{1,32}$/),
    bucket: z.string().min(3).max(63),
    prefix: z.string().max(512),
    addressing: z.enum(['path', 'virtual']),
    accessKeyId: z.string().min(1).max(256),
    secretAccessKey: z.string().min(1).max(512),
    sessionToken: z.string().min(1).max(8192).optional(),
    encrypt: z.boolean(),
    passphrase: z.string().min(1).max(1024).optional(),
    network: NetworkSchema,
  })
  .strict()
  .refine((v) => !v.encrypt || Boolean(v.passphrase), 'Encryption needs a passphrase.');

/** Collections are validated structurally downstream (prepareCollectionForSync). */
export const S3SyncRunSchema = z
  .object({
    collectionId: CollectionIdSchema,
    collection: z
      .object({ id: z.string(), name: z.string(), items: z.array(z.unknown()) })
      .passthrough(),
    resolutions: z
      .record(
        z.string().max(1024),
        z
          .object({
            content: z.string().max(2_000_000).nullable(),
            remoteSha256: z
              .string()
              .regex(/^[0-9a-f]{64}$/)
              .nullable(),
            localSha256: z
              .string()
              .regex(/^[0-9a-f]{64}$/)
              .nullable(),
          })
          .strict()
      )
      .optional(),
    adoptRemote: z.boolean().optional(),
    network: NetworkSchema,
  })
  .strict();

export const S3SyncCommitSchema = z
  .object({ collectionId: CollectionIdSchema, commitToken: z.string().regex(/^[0-9a-f]{32}$/) })
  .strict();

export const S3SyncCollectionIdSchema = z.object({ collectionId: CollectionIdSchema }).strict();
