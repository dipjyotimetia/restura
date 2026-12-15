import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { link, lstat, mkdir, open, readdir, realpath, unlink, writeFile } from 'node:fs/promises';
import { dirname, join, relative, sep } from 'node:path';
import { sha256Hex } from '@shared/protocol/crypto-utils';
import { httpObservationDigest, parseHttpRegressionCase } from '@shared/regression/http-case';
import { BrowserWindow, dialog, ipcMain } from 'electron';
import { z } from 'zod';
import { IPC } from '../../shared/channels';
import type { SaveHttpRegressionRefusal, SaveHttpRegressionResult } from '../../types/api/platform';
import { createValidatedEventHandler } from '../ipc/ipc-validators';
import { consumeRegressionStatus, regressionStatus } from './regression-observations';

const httpStatus = z.number().int().min(100).max(599);
export const SaveHttpRegressionSchema = z.strictObject({
  collectionDirectory: z.string().min(1).max(4096),
  /** Folder names and the request name inside the collection: its stable identity on disk. */
  requestPath: z.array(z.string().min(1).max(256)).min(1).max(32),
  token: z.uuid(),
  expectedStatus: httpStatus,
});

export type SaveHttpRegressionInput = z.infer<typeof SaveHttpRegressionSchema>;

export type HttpRegressionPlan = {
  directory: string;
  target: string;
  /** Repository-relative, `/`-separated path of the case file: shown before writing. */
  file: string;
  contents: Buffer;
};

const DIRECTORY = 'restura-regressions';
const STALE_PENDING_MS = 10 * 60_000;
const MAX_ANCESTORS = 64;

async function exists(path: string): Promise<boolean> {
  const stat = await lstat(path).catch(() => undefined);
  return !!stat && (stat.isDirectory() || stat.isFile());
}

/** The nearest ancestor of the collection that holds `.git` (a directory or a worktree file). */
async function repositoryRoot(collection: string): Promise<string | null> {
  let current = dirname(collection);
  for (let depth = 0; depth < MAX_ANCESTORS; depth++) {
    if (await exists(join(current, '.git'))) return current;
    const parent = dirname(current);
    if (parent === current) return null;
    current = parent;
  }
  return null;
}

const segments = (path: string) => path.split(sep).filter(Boolean);

type PlanResult =
  | { ok: true; plan: HttpRegressionPlan }
  | { ok: false; reason: SaveHttpRegressionRefusal };

/**
 * Work out the case and its exact destination without writing anything.
 * IDs are derived from repository-relative locations, so the same request,
 * observation and expectation give the same file on every machine and load.
 */
export async function planHttpRegressionCase(
  input: Omit<SaveHttpRegressionInput, 'token'> & { observedStatus: number },
  resolvePath: (path: string) => Promise<string | null>
): Promise<PlanResult> {
  const collection = await resolvePath(input.collectionDirectory);
  if (!collection) return { ok: false, reason: 'unsafe-destination' };
  const roots = await Promise.all(
    ['opencollection.yml', 'opencollection.yaml'].map((name) =>
      lstat(join(collection, name)).catch(() => undefined)
    )
  );
  if (!roots.some((root) => root?.isFile())) return { ok: false, reason: 'not-an-opencollection' };
  // Cases live beside the collection, inside the same repository: a collection
  // that is itself the repository root has no sibling folder in the repository.
  if (await exists(join(collection, '.git'))) {
    return { ok: false, reason: 'collection-is-repository-root' };
  }
  const repository = await repositoryRoot(collection);
  if (!repository) return { ok: false, reason: 'not-a-repository' };
  const directory = join(dirname(collection), DIRECTORY);
  if ((await resolvePath(directory)) !== directory) {
    return { ok: false, reason: 'unsafe-destination' };
  }

  const collectionId = await sha256Hex(JSON.stringify(segments(relative(repository, collection))));
  const requestId = await sha256Hex(JSON.stringify(input.requestPath));
  const caseId = await sha256Hex(
    JSON.stringify([collectionId, requestId, input.observedStatus, input.expectedStatus])
  );
  const observation = {
    selections: [{ id: 'status', kind: 'status' as const, value: input.observedStatus }],
  };
  const result = parseHttpRegressionCase({
    schemaVersion: 1,
    caseId,
    revision: 1,
    collectionId,
    requestId,
    observation,
    observationDigest: await httpObservationDigest(observation),
    assertions: [{ selectionId: 'status', equals: input.expectedStatus }],
  });
  if (!result.ok) return { ok: false, reason: 'unsafe-destination' };
  const target = join(directory, `${caseId}.json`);
  if ((await resolvePath(target)) !== target) return { ok: false, reason: 'unsafe-destination' };
  return {
    ok: true,
    plan: {
      directory,
      target,
      file: segments(relative(repository, target)).join('/'),
      contents: Buffer.from(`${JSON.stringify(result.value, null, 2)}\n`),
    },
  };
}

/** Remove temporary files that an interrupted save left behind. */
async function removeStalePending(directory: string): Promise<void> {
  const names = await readdir(directory).catch(() => [] as string[]);
  await Promise.all(
    names
      .filter((name) => /^\.[0-9a-f-]{36}\.pending$/.test(name))
      .map(async (name) => {
        const path = join(directory, name);
        const stat = await lstat(path).catch(() => undefined);
        if (stat?.isFile() && Date.now() - stat.mtimeMs > STALE_PENDING_MS) {
          await unlink(path).catch(() => undefined);
        }
      })
  );
}

/** Publish atomically: never overwrite, and report an identical existing case as a duplicate. */
export async function publishHttpRegressionCase(
  plan: HttpRegressionPlan
): Promise<SaveHttpRegressionResult> {
  await mkdir(plan.directory, { recursive: true });
  if ((await realpath(plan.directory)) !== plan.directory) {
    return { ok: false, reason: 'unsafe-destination' };
  }
  await removeStalePending(plan.directory);
  const pending = join(plan.directory, `.${randomUUID()}.pending`);
  await writeFile(pending, plan.contents, { flag: 'wx', mode: 0o600 });
  try {
    // Publishing by link is atomic and cannot overwrite an existing case.
    await link(pending, plan.target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    return (await sameContents(plan.target, plan.contents))
      ? { ok: true, outcome: 'duplicate', file: plan.file }
      : { ok: false, reason: 'different-case-exists' };
  } finally {
    await unlink(pending).catch(() => undefined);
  }
  return { ok: true, outcome: 'written', file: plan.file };
}

async function sameContents(path: string, contents: Buffer): Promise<boolean> {
  const existing = await open(
    path,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)
  );
  try {
    const stat = await existing.stat();
    if (!stat.isFile() || stat.size !== contents.length) return false;
    const buffer = Buffer.alloc(contents.length + 1);
    const { bytesRead } = await existing.read(buffer);
    return bytesRead === contents.length && buffer.subarray(0, bytesRead).equals(contents);
  } finally {
    await existing.close();
  }
}

export function registerHttpRegressionIPC(resolvePath: (path: string) => Promise<string | null>) {
  ipcMain.handle(
    IPC.fs.saveHttpRegression,
    createValidatedEventHandler(
      IPC.fs.saveHttpRegression,
      SaveHttpRegressionSchema,
      async (input, event): Promise<SaveHttpRegressionResult> => {
        try {
          const observedStatus = regressionStatus(event.sender.id, input.token);
          const window = BrowserWindow.fromWebContents(event.sender);
          if (!window || observedStatus === undefined) {
            return { ok: false, reason: 'receipt-expired' };
          }
          const proposed = await resolvePath(input.collectionDirectory);
          if (!proposed) return { ok: false, reason: 'unsafe-destination' };
          const picked = await dialog.showOpenDialog(window, {
            title: `Confirm collection folder for HTTP status ${observedStatus} → ${input.expectedStatus}`,
            defaultPath: proposed,
            properties: ['openDirectory'],
          });
          const folder = picked.filePaths[0];
          if (picked.canceled || !folder) return { ok: false, reason: 'cancelled' };
          if ((await resolvePath(folder)) !== proposed) {
            return { ok: false, reason: 'folder-changed' };
          }
          const planned = await planHttpRegressionCase(
            { ...input, collectionDirectory: folder, observedStatus },
            resolvePath
          );
          if (!planned.ok) return planned;
          // The exact file is known only here: show it before anything is written.
          const confirm = await dialog.showMessageBox(window, {
            type: 'question',
            buttons: ['Write case', 'Cancel'],
            defaultId: 0,
            cancelId: 1,
            message: 'Write this regression case?',
            detail: [
              `File: ${planned.plan.file}`,
              `Request: ${input.requestPath.join(' / ')}`,
              `Observed HTTP status ${observedStatus}, expected ${input.expectedStatus}.`,
              'Only the status is saved. Restura will not stage or commit the file.',
            ].join('\n'),
          });
          if (confirm.response !== 0) return { ok: false, reason: 'cancelled' };
          if (consumeRegressionStatus(event.sender.id, input.token) !== observedStatus) {
            return { ok: false, reason: 'receipt-expired' };
          }
          return await publishHttpRegressionCase(planned.plan);
        } catch {
          return { ok: false, reason: 'write-failed' };
        }
      }
    )
  );
}
