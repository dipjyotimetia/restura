/**
 * Desktop quit handshake, renderer side. Before the app quits or a window
 * closes, main asks this window to flush its persistence and to report the
 * folder-backed collections whose edits are not on disk; on the user's
 * choice it then asks again to save or to discard them
 * (electron/main/lifecycle/quit-guard.ts). No-op on the web.
 */

import { useEffect } from 'react';
import { flushDebouncedStorage } from '@/lib/shared/debouncedStorage';
import { whenPersistWritesSettled } from '@/lib/shared/persistence/pendingWrites';
import { getElectronAPI } from '@/lib/shared/platform';
import {
  discardUnsavedFileCollections,
  listUnsavedFileCollections,
  saveUnsavedFileCollections,
  whenFileCollectionSavesSettled,
} from '@/store/lib/fileCollectionQuit';
import type { QuitReply, QuitRequest } from '../../electron/types/electron-api';

/** Run one quit request and build the reply. Never rejects. */
export async function answerQuitRequest(request: QuitRequest): Promise<QuitReply> {
  try {
    let failures: QuitReply['failures'];
    if (request.phase === 'save') {
      const failed = await saveUnsavedFileCollections();
      failures = failed.map(({ name, error }) => ({ name, error }));
    } else if (request.phase === 'discard') {
      discardUnsavedFileCollections();
    } else {
      await whenFileCollectionSavesSettled();
    }
    // Write what the phase changed (and anything still on a debounce timer),
    // then wait for the encrypted writes to land.
    await flushDebouncedStorage();
    await whenPersistWritesSettled();
    return {
      requestId: request.requestId,
      ok: failures === undefined || failures.length === 0,
      unsaved: listUnsavedFileCollections(),
      ...(failures && failures.length > 0 ? { failures } : {}),
    };
  } catch (error) {
    console.error('[quit] could not answer the quit request', error);
    let unsaved: QuitReply['unsaved'] = [];
    try {
      unsaved = listUnsavedFileCollections();
    } catch {
      // report nothing rather than not answering
    }
    return { requestId: request.requestId, ok: false, unsaved };
  }
}

/** Mount once at the app root. */
export function useQuitHandshake(): void {
  useEffect(() => {
    const quit = getElectronAPI()?.quit;
    if (!quit) return;
    return quit.onRequest((request) => {
      void answerQuitRequest(request).then((reply) =>
        quit.reply(reply).catch((error: unknown) => {
          console.error('[quit] could not send the quit reply', error);
        })
      );
    });
  }, []);
}
