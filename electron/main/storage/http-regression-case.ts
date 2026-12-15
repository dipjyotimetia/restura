import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { link, lstat, mkdir, open, realpath, unlink, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { canonicalHttpObservation, parseHttpRegressionCase } from '@shared/regression/http-case';
import { BrowserWindow, dialog, ipcMain } from 'electron';
import { z } from 'zod';
import { IPC } from '../../shared/channels';
import { createValidatedEventHandler } from '../ipc/ipc-validators';
import { consumeRegressionStatus, regressionStatus } from './regression-observations';

const httpStatus = z.number().int().min(100).max(599);
export const SaveHttpRegressionSchema = z.strictObject({
  collectionDirectory: z.string().min(1).max(4096),
  collectionId: z.uuid(),
  requestId: z.uuid(),
  token: z.uuid(),
  expectedStatus: httpStatus,
});

export type SaveHttpRegressionInput = z.infer<typeof SaveHttpRegressionSchema>;

export async function saveHttpRegressionCase(
  input: SaveHttpRegressionInput & { observedStatus: number },
  resolvePath: (path: string) => Promise<string | null>
): Promise<{ fileName: string; outcome: 'written' | 'duplicate' } | null> {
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

  const caseId = createHash('sha256')
    .update(
      JSON.stringify([
        input.collectionId,
        input.requestId,
        input.observedStatus,
        input.expectedStatus,
      ])
    )
    .digest('hex');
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
  const pending = join(directory, `.${randomUUID()}.pending`);
  const contents = Buffer.from(`${JSON.stringify(result.value, null, 2)}\n`);
  await writeFile(pending, contents, {
    flag: 'wx',
    mode: 0o600,
  });
  try {
    // Publishing by link is atomic and cannot overwrite an existing case.
    await link(pending, target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      const existing = await open(
        target,
        constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)
      );
      try {
        const stat = await existing.stat();
        if (!stat.isFile() || stat.size !== contents.length) return null;
        const buffer = Buffer.alloc(contents.length + 1);
        const { bytesRead } = await existing.read(buffer);
        return bytesRead === contents.length && buffer.subarray(0, bytesRead).equals(contents)
          ? { fileName: basename(target), outcome: 'duplicate' }
          : null;
      } finally {
        await existing.close();
      }
    }
    throw error;
  } finally {
    await unlink(pending).catch(() => undefined);
  }
  return { fileName: basename(target), outcome: 'written' };
}

export function registerHttpRegressionIPC(resolvePath: (path: string) => Promise<string | null>) {
  ipcMain.handle(
    IPC.fs.saveHttpRegression,
    createValidatedEventHandler(
      IPC.fs.saveHttpRegression,
      SaveHttpRegressionSchema,
      async (input, event) => {
        try {
          const observedStatus = regressionStatus(event.sender.id, input.token);
          const window = BrowserWindow.fromWebContents(event.sender);
          if (!window || observedStatus === undefined) return null;
          const proposed = await resolvePath(input.collectionDirectory);
          if (!proposed) return null;
          const picked = await dialog.showOpenDialog(window, {
            title: `Confirm collection folder for HTTP status ${observedStatus} → ${input.expectedStatus}`,
            defaultPath: proposed,
            properties: ['openDirectory'],
          });
          const folder = picked.filePaths[0];
          if (picked.canceled || !folder || (await resolvePath(folder)) !== proposed) return null;
          if (consumeRegressionStatus(event.sender.id, input.token) !== observedStatus) return null;
          return await saveHttpRegressionCase(
            { ...input, collectionDirectory: folder, observedStatus },
            resolvePath
          );
        } catch {
          return null;
        }
      }
    )
  );
}
