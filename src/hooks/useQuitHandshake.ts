/**
 * Desktop quit handshake, renderer side. Before the app quits or a window
 * closes, main asks this window to flush its persistence and to report the
 * folder-backed collections whose edits are not on disk and the open editors
 * with unsaved changes; on the user's
 * choice it then asks again to save or to discard them
 * (electron/main/lifecycle/quit-guard.ts). No-op on the web.
 */

import { useEffect } from 'react';
import { flushDebouncedStorage } from '@/lib/shared/debouncedStorage';
import { commitPendingDrafts } from '@/lib/shared/pendingDrafts';
import { retryFailedWrites } from '@/lib/shared/persistence/failedWrites';
import { whenPersistWritesSettled } from '@/lib/shared/persistence/pendingWrites';
import { isSaveFailing } from '@/lib/shared/persistence/storageEvents';
import { getElectronAPI } from '@/lib/shared/platform';
import {
  discardUnsavedFileCollections,
  listUnsavedFileCollections,
  saveUnsavedFileCollections,
  whenFileCollectionSavesSettled,
} from '@/store/lib/fileCollectionQuit';
import {
  discardUnsavedEditors,
  listUnsavedEditors,
  saveUnsavedEditors,
} from '@/store/lib/unsavedEditors';
import type { QuitReply, QuitRequest } from '../../electron/types/electron-api';

const DATABASE_NAME = "Restura's database";

function listUnsaved(): QuitReply['unsaved'] {
  const database = isSaveFailing()
    ? [{ kind: 'editor' as const, collectionId: 'db', name: DATABASE_NAME, directoryPath: '' }]
    : [];
  return [...database, ...listUnsavedEditors(), ...listUnsavedFileCollections()];
}

/** Run one quit request and build the reply. Never rejects. */
export async function answerQuitRequest(request: QuitRequest): Promise<QuitReply> {
  try {
    commitPendingDrafts();
    let failures: QuitReply['failures'];
    if (request.phase === 'save') {
      // Editors first: a workflow saved here makes its folder collection unsaved.
      const failed = [...saveUnsavedEditors(), ...(await saveUnsavedFileCollections())];
      failures = failed.map(({ name, error }) => ({ name, error }));
    } else if (request.phase === 'discard') {
      discardUnsavedEditors();
      discardUnsavedFileCollections();
    } else {
      await whenFileCollectionSavesSettled();
    }
    // Write what the phase changed (and anything still on a debounce timer),
    // then wait for the encrypted writes to land.
    await flushDebouncedStorage();
    await whenPersistWritesSettled();
    if (!(await retryFailedWrites()) && request.phase === 'save') {
      failures = [...(failures ?? []), { name: DATABASE_NAME, error: 'cannot be written to' }];
    }
    return {
      requestId: request.requestId,
      ok: failures === undefined || failures.length === 0,
      unsaved: listUnsaved(),
      ...(failures && failures.length > 0 ? { failures } : {}),
    };
  } catch (error) {
    console.error('[quit] could not answer the quit request', error);
    let unsaved: QuitReply['unsaved'] = [];
    try {
      unsaved = listUnsaved();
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
