import { gitRefNameProblem } from '@shared/git-ref-name';
import { z } from 'zod';

export const GitDirectoryInputSchema = z.object({
  directoryPath: z.string().min(1).max(2048),
});

export const GitDiffInputSchema = GitDirectoryInputSchema.extend({
  filePath: z.string().min(1).max(2048),
  staged: z.boolean().optional(),
});

export const GitLogInputSchema = GitDirectoryInputSchema.extend({
  limit: z.number().int().min(1).max(500).optional(),
});

export const GitAddFilesInputSchema = GitDirectoryInputSchema.extend({
  filePaths: z.array(z.string().min(1).max(2048)).min(1).max(1000),
});

export const GitCommitInputSchema = GitDirectoryInputSchema.extend({
  message: z.string().min(1).max(5000),
  all: z.boolean().optional(),
  paths: z.array(z.string().min(1).max(2048)).max(1000).optional(),
});

const GitRefNameSchema = z.string().superRefine((name, context) => {
  const message = gitRefNameProblem(name);
  if (message) context.addIssue({ code: 'custom', message });
});

export const GitRefInputSchema = GitDirectoryInputSchema.extend({
  name: GitRefNameSchema,
});

export const GitCloneInputSchema = z.object({
  parentDirectory: z.string().min(1).max(2048),
  remoteUrl: z.string().min(1).max(2048),
  directoryName: z.string().min(1).max(255),
});

export const GitMergeStartSchema = GitDirectoryInputSchema.extend({
  sourceRef: GitRefNameSchema,
  expectedSha: z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i),
});

export const GitMergeConflictSchema = GitDirectoryInputSchema.extend({
  conflictId: z.string().regex(/^[0-9a-f]{64}$/i),
});

export const GitMergeResolutionSchema = GitDirectoryInputSchema.extend({
  resolution: z.discriminatedUnion('kind', [
    z.object({
      conflictId: z.string().regex(/^[0-9a-f]{64}$/i),
      kind: z.literal('content'),
      content: z.string().max(2 * 1024 * 1024),
    }),
    z.object({
      conflictId: z.string().regex(/^[0-9a-f]{64}$/i),
      kind: z.literal('choice'),
      choice: z.enum(['base', 'local', 'incoming', 'delete']),
    }),
  ]),
});

/** One-click Sync (ADR 0047 P2): optional commit note and resolved-merge message. */
export const GitSyncInputSchema = GitDirectoryInputSchema.extend({
  message: z.string().max(2000).optional(),
  mergeMessage: z.string().max(5000).optional(),
});

/**
 * Add/replace a remote. The handler re-validates the URL (https/ssh/git@ only);
 * this rejects option-shaped input at the IPC boundary.
 */
export const GitSetRemoteInputSchema = GitDirectoryInputSchema.extend({
  url: z
    .string()
    .trim()
    .min(1)
    .max(2048)
    .refine((value) => !value.startsWith('-'), 'Remote URL must not start with "-"')
    .refine((value) => !/[\s\x00-\x1f\x7f]/.test(value), 'Remote URL must not contain whitespace'),
  name: z
    .string()
    .regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/)
    .optional(),
});

export const GitMergeCompleteSchema = GitDirectoryInputSchema.extend({
  message: z.string().min(1).max(5000),
});
