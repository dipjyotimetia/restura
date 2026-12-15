import { createHash, randomUUID } from 'node:crypto';
import { link, lstat, mkdir, realpath, unlink, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { canonicalHttpObservation, parseHttpRegressionCase } from '@shared/regression/http-case';
import { ipcMain } from 'electron';
import { z } from 'zod';
import { IPC } from '../../shared/channels';
import { createValidatedHandler } from '../ipc/ipc-validators';

const httpStatus = z.number().int().min(100).max(599);
export const SaveHttpRegressionSchema = z.strictObject({
  collectionDirectory: z.string().min(1).max(4096),
  collectionId: z.uuid(),
  requestId: z.uuid(),
  observedStatus: httpStatus,
  expectedStatus: httpStatus,
});

export type SaveHttpRegressionInput = z.infer<typeof SaveHttpRegressionSchema>;

export async function saveHttpRegressionCase(
  input: SaveHttpRegressionInput,
  resolvePath: (path: string) => Promise<string | null>
): Promise<{ fileName: string } | null> {
  const collection = await resolvePath(input.collectionDirectory);
  if (!collection) return null;
  const repo = dirname(collection);
  const gitMarker = await lstat(join(repo, '.git')).catch(() => undefined);
  if (!gitMarker || !(gitMarker.isDirectory() || gitMarker.isFile())) return null;
  const roots = await Promise.all(
    ['opencollection.yml', 'opencollection.yaml'].map((name) =>
      lstat(join(collection, name)).catch(() => undefined)
    )
  );
  if (!roots.some((root) => root?.isFile())) return null;
  const directory = join(repo, 'restura-regressions');
  if (directory === collection || (await resolvePath(directory)) !== directory) return null;

  const caseId = randomUUID();
  const observation = {
    selections: [{ id: 'status', kind: 'status' as const, value: input.observedStatus }],
  };
  const result = parseHttpRegressionCase({
    schemaVersion: 1,
    caseId,
    revision: 1,
    collectionId: input.collectionId,
    requestId: input.requestId,
    observation,
    observationDigest: createHash('sha256')
      .update(canonicalHttpObservation(observation))
      .digest('hex'),
    assertions: [{ selectionId: 'status', equals: input.expectedStatus }],
  });
  if (!result.ok) return null;

  await mkdir(directory, { recursive: true });
  if ((await realpath(directory)) !== directory) return null;
  const target = join(directory, `${caseId}.json`);
  if ((await resolvePath(target)) !== target) return null;
  const pending = join(directory, `.${caseId}.pending`);
  await writeFile(pending, `${JSON.stringify(result.value, null, 2)}\n`, {
    flag: 'wx',
    mode: 0o600,
  });
  try {
    // Publishing by link is atomic and cannot overwrite an existing case.
    await link(pending, target);
  } finally {
    await unlink(pending).catch(() => undefined);
  }
  return { fileName: basename(target) };
}

export function registerHttpRegressionIPC(resolvePath: (path: string) => Promise<string | null>) {
  ipcMain.handle(
    IPC.fs.saveHttpRegression,
    createValidatedHandler(IPC.fs.saveHttpRegression, SaveHttpRegressionSchema, async (input) => {
      try {
        return await saveHttpRegressionCase(input, resolvePath);
      } catch {
        return null;
      }
    })
  );
}
