import { formatBytes } from '@/lib/shared/utils';
import type { Response } from '@/types';

/** Asks the open HTTP request to send again and save the body to a file. */
export const SEND_AND_DOWNLOAD_EVENT = 'restura:send-and-download';

/** What happened to a body that did not go into the response, in one sentence. */
export function downloadNotice(response: Response): string | undefined {
  const { download } = response;
  if (!download) return undefined;
  return download.state === 'saved'
    ? `Saved to a file: ${download.fileName} (${formatBytes(response.size)}).`
    : 'Not saved: the save dialog was closed.';
}

/** The response history and the console keep: a note instead of the file's path. */
export function withoutDownloadPath(response: Response): Response {
  const { download: _download, ...kept } = response;
  const notice = downloadNotice(response);
  if (!notice) return response;
  return { ...kept, bodyNotice: kept.bodyNotice ? `${notice} ${kept.bodyNotice}` : notice };
}
