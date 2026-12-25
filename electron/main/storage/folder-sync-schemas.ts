/** What a window may send about folder sync (collection-folder-sync.ts). */
import { z } from 'zod';
import { FilePathSchema } from '../ipc/ipc-validators';

export const SetFolderSyncSchema = z.tuple([FilePathSchema, z.boolean(), z.boolean().optional()]);
export const ResolveSyncConflictSchema = z.tuple([
  FilePathSchema,
  z.discriminatedUnion('kind', [
    z.object({
      conflictId: z.string().min(1).max(128),
      kind: z.literal('content'),
      content: z.string().max(5_000_000),
    }),
    z.object({
      conflictId: z.string().min(1).max(128),
      kind: z.literal('choice'),
      choice: z.enum(['base', 'local', 'incoming', 'delete']),
    }),
    z.object({ conflictId: z.string().min(1).max(128), kind: z.literal('keep-both') }),
  ]),
]);
export const MergeExternalSchema = z.tuple([
  z.object({ id: z.string(), name: z.string(), items: z.array(z.unknown()) }).passthrough(),
  FilePathSchema,
  z.record(z.string().max(256), z.string().max(4096)).optional(),
]);
