import { randomBytes } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import * as fsp from 'node:fs/promises';
import * as path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as NodeWebStream } from 'node:stream/web';
import { getHeaderCI } from '@shared/protocol/binary';
import { suggestedFileName } from '@shared/protocol/download-name';
import type { BodySink, SinkHead } from '@shared/protocol/response-body';
import type { ResponseDownload } from '@shared/types/http';
import {
  app,
  BrowserWindow,
  dialog,
  type SaveDialogOptions,
  shell,
  type WebContents,
} from 'electron';
import { EVENT } from '../../shared/channels';
import type { ElectronHttpDownloadProgress } from '../../types/api/protocols/http';
import {
  hasGitMetadataSegment,
  isCanonicalInputPath,
  isGrantableRoot,
  isRealTargetDenylisted,
  resolveCheckedPath,
} from '../storage/file-operations';
import { isMainOwnedUserDataFile } from '../storage/userdata-guard';
import type { HttpResponse } from './http-response-types';

/** Progress goes to the window at most this often. */
const PROGRESS_INTERVAL_MS = 100;

/** Finished downloads by request, for "Show in folder": the window never sends a path. */
const savedPaths = new Map<string, string>();

/** Files being written, each settling once its partial file is renamed or removed. */
const writing = new Map<AbortController, Promise<unknown>>();

/** Quit: stop every download and wait until its partial file is gone. */
export async function stopDownloads(): Promise<void> {
  for (const stop of writing.keys()) stop.abort();
  await Promise.allSettled(writing.values());
}

export async function revealDownload(
  requestId: string
): Promise<{ ok: true } | { ok: false; error: string }> {
  const file = savedPaths.get(requestId);
  if (!file) return { ok: false, error: 'This download is no longer remembered.' };
  try {
    await fsp.access(file);
  } catch {
    return { ok: false, error: 'The file was moved or deleted.' };
  }
  shell.showItemInFolder(file);
  return { ok: true };
}

/**
 * The real path to write for a file the user picked in a native dialog, or null
 * when it is a system, credential, git, startup-code or main-owned location.
 * The folder may be any other, the top of an external drive included: every
 * denylist matches by prefix, so checking the file covers its folder. Only the
 * folder's symlinks are resolved, because a rename replaces the file's own.
 */
export async function downloadTarget(picked: string): Promise<string | null> {
  if (!isCanonicalInputPath(picked)) return null;
  try {
    const target = path.join(await fsp.realpath(path.dirname(picked)), path.basename(picked));
    if (await resolveCheckedPath(target)) return target;
    const refused =
      !isGrantableRoot(target) ||
      hasGitMetadataSegment(target) ||
      isMainOwnedUserDataFile(target, app.getPath('userData')) ||
      (await isRealTargetDenylisted(target));
    return refused ? null : target;
  } catch {
    return null;
  }
}

const mb = (bytes: number): string => `${(bytes / 1024 / 1024).toFixed(1)} MB`;

/** Why the file is not there, in words for the user. The partial file is gone by now. */
function failure(err: unknown, received: number): Error {
  const { code, syscall, message } = err as NodeJS.ErrnoException;
  if (code === 'ENOSPC') return new Error('Download not saved: the disk is full.');
  if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') {
    return new Error('Download not saved: you can’t write to that folder.');
  }
  const local = syscall === 'open' || syscall === 'write' || syscall === 'rename';
  return new Error(
    local
      ? `Download not saved: ${message}`
      : `Download not saved: the response broke off after ${mb(received)} (${message}).`
  );
}

/**
 * Stream `body` into `target`. It is written under a temporary name in the same
 * folder and renamed when complete, so `target` never holds part of a file.
 */
export async function writeDownload(
  body: ReadableStream<Uint8Array>,
  target: string,
  onBytes: (received: number) => void,
  signal?: AbortSignal
): Promise<number> {
  const partial = path.join(
    path.dirname(target),
    `restura-download-${randomBytes(4).toString('hex')}.part`
  );
  let received = 0;
  try {
    await pipeline(
      Readable.fromWeb(body as NodeWebStream<Uint8Array>),
      async function* count(source: AsyncIterable<Uint8Array>) {
        for await (const chunk of source) {
          received += chunk.byteLength;
          onBytes(received);
          yield chunk;
        }
      },
      createWriteStream(partial, { flags: 'wx' }),
      { signal }
    );
    await fsp.rename(partial, target);
    return received;
  } catch (err) {
    await fsp.rm(partial, { force: true }).catch(() => undefined);
    signal?.throwIfAborted();
    throw failure(err, received);
  }
}

/** One "Send and download": the sink for the shared core, and what became of the body. */
export function createDownload(
  sender: WebContents,
  requestId: string,
  signal: AbortSignal
): { sink: BodySink; outcome: () => ResponseDownload | undefined } {
  let outcome: ResponseDownload | undefined;
  const report = (progress: Omit<ElectronHttpDownloadProgress, 'requestId'>): void => {
    if (!sender.isDestroyed()) {
      sender.send(EVENT.httpDownloadProgress, { requestId, ...progress });
    }
  };

  const sink: BodySink = async (head, body) => {
    // Only a success is worth a file; an error page saved as `report.pdf` is a trap.
    if (head.status < 200 || head.status > 299) return undefined;
    const total = head.total === undefined ? {} : { total: head.total };
    report({ phase: 'choosing', received: 0, ...total });
    const askedAt = performance.now();
    const target = await pickFile(sender, head, signal);
    const pausedMs = Math.round(performance.now() - askedAt);
    if (!target) {
      await body.cancel().catch(() => undefined);
      signal.throwIfAborted();
      outcome = { state: 'dismissed', requestId, pausedMs };
      return { size: 0, pausedMs };
    }
    report({ phase: 'saving', received: 0, ...total });
    let reportedAt = performance.now();
    const stop = new AbortController();
    const file = writeDownload(
      body,
      target,
      (received) => {
        if (performance.now() - reportedAt < PROGRESS_INTERVAL_MS) return;
        reportedAt = performance.now();
        report({ phase: 'saving', received, ...total });
      },
      AbortSignal.any([signal, stop.signal])
    );
    writing.set(stop, file);
    const size = await file.finally(() => writing.delete(stop));
    savedPaths.set(requestId, target);
    outcome = {
      state: 'saved',
      requestId,
      path: target,
      fileName: path.basename(target),
      pausedMs,
    };
    return { size, pausedMs };
  };
  return { sink, outcome: () => outcome };
}

/**
 * Ask where to save. The request has been sent by now, so a location that the
 * file policy refuses must not cost its response: the dialog opens again.
 */
async function pickFile(
  sender: WebContents,
  head: SinkHead,
  signal: AbortSignal
): Promise<string | undefined> {
  const name = suggestedFileName(head.url, {
    disposition: getHeaderCI(head.headers, 'content-disposition'),
    contentType: getHeaderCI(head.headers, 'content-type'),
  });
  let options: SaveDialogOptions = {
    title: 'Save response',
    defaultPath: path.join(app.getPath('downloads'), name),
    filters: [{ name: 'All Files', extensions: ['*'] }],
  };
  while (!signal.aborted) {
    const window = BrowserWindow.fromWebContents(sender);
    const { canceled, filePath } = window
      ? await dialog.showSaveDialog(window, options)
      : await dialog.showSaveDialog(options);
    if (canceled || signal.aborted) return undefined;
    const target = await downloadTarget(filePath);
    if (target) return target;
    // macOS shows `message` and no title; the other systems the reverse.
    const message = 'Restura does not write to that folder. Choose another one.';
    options = { ...options, title: message, message };
  }
  return undefined;
}

/** Why a download shows its response instead of saving it. */
function notSavedNotice(status: number, statusText: string, hasBody: boolean): string {
  if (status < 200 || status > 299) {
    return `Not saved to a file: the server answered ${`${status} ${statusText}`.trim()}.${
      hasBody ? ' Its response is shown below.' : ''
    }`;
  }
  return 'Not saved to a file: this response has no body.';
}

/** Send, and stream a successful body into a file the user picks. */
export async function downloadHttpResponse<T extends { requestId: string; signal: AbortSignal }>(
  config: T,
  sender: WebContents,
  send: (config: T, sink: BodySink) => Promise<HttpResponse>
): Promise<HttpResponse> {
  const { sink, outcome } = createDownload(sender, config.requestId, config.signal);
  const response = await send(config, sink);
  const download = outcome();
  if (download) return { ...response, download };
  const notice = notSavedNotice(response.status, response.statusText, (response.size ?? 0) > 0);
  return {
    ...response,
    bodyNotice: response.bodyNotice ? `${notice} ${response.bodyNotice}` : notice,
  };
}
