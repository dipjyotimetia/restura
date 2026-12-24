/**
 * Quit handshake (review findings 4, 28, 29). Before the app quits, and before
 * a window closes, main asks each window's renderer to flush its persistence
 * (debounced snapshots, Dexie writes still encrypting) and to report the
 * folder-backed collections whose edits are not on disk and the editors with an
 * unsaved draft (a workflow). When there are some, and
 * nothing else would keep them (app quit, or the last window), a native
 * Save / Don't Save / Cancel box asks the user. Save runs the renderer's
 * normal save path; Don't Save clears the unsaved marker so the next launch
 * reloads from disk. A renderer that does not answer in time does not block
 * the quit: the persisted unsaved marker still raises a conflict at the next
 * launch instead of overwriting the edits.
 */

import { randomUUID } from 'node:crypto';
import { createLogger } from '@shared/runtime/logger';
import {
  app,
  autoUpdater,
  BrowserWindow,
  dialog,
  ipcMain,
  type MessageBoxOptions,
  type WebContents,
} from 'electron';
import { z } from 'zod';
import { EVENT, IPC } from '../../shared/channels';
import type { QuitRequestPhase, UnsavedFolderCollection } from '../../types/electron-api';
import { createValidatedEventHandler, NoInputSchema } from '../ipc/ipc-validators';

const log = createLogger('quit-guard');

/** A flush (or discard) answer: persistence writes are local and fast. */
export const FLUSH_TIMEOUT_MS = 2000;
/** A save answer: writes YAML for every unsaved collection (and OWS files). */
export const SAVE_TIMEOUT_MS = 20_000;

const UnsavedSchema = z
  .object({
    kind: z.enum(['folder', 'editor']).optional(),
    collectionId: z.string().min(1).max(256),
    name: z.string().max(512),
    directoryPath: z.string().max(4096),
  })
  .strict();

export const QuitReplySchema = z
  .object({
    requestId: z.string().min(1).max(128),
    ok: z.boolean(),
    unsaved: z.array(UnsavedSchema).max(1000),
    failures: z
      .array(z.object({ name: z.string().max(512), error: z.string().max(2000) }).strict())
      .max(1000)
      .optional(),
  })
  .strict();

type Reply = z.infer<typeof QuitReplySchema>;

/** Sends quit requests to renderers and matches their replies (sender-checked). */
export class QuitRequester {
  private readonly pending = new Map<
    string,
    { contentsId: number; finish: (reply: Reply | null) => void }
  >();
  private readonly ready = new Set<number>();

  /** The renderer of `contents` answers quit requests (it called `quit:ready`). */
  markReady(contents: WebContents): void {
    if (this.ready.has(contents.id)) return;
    this.ready.add(contents.id);
    contents.once('destroyed', () => this.ready.delete(contents.id));
  }

  isReady(contents: WebContents): boolean {
    return this.ready.has(contents.id) && !contents.isDestroyed();
  }

  /** Ask one window; resolves null on timeout or when the window goes away. */
  ask(contents: WebContents, phase: QuitRequestPhase, timeoutMs: number): Promise<Reply | null> {
    if (contents.isDestroyed()) return Promise.resolve(null);
    const requestId = randomUUID();
    const pending = this.pending;
    return new Promise<Reply | null>((resolve) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const finish = (reply: Reply | null): void => {
        if (!pending.delete(requestId)) return;
        if (timer) clearTimeout(timer);
        if (!contents.isDestroyed()) contents.removeListener('destroyed', onGone);
        resolve(reply);
      };
      const onGone = (): void => finish(null);
      pending.set(requestId, { contentsId: contents.id, finish });
      timer = setTimeout(() => {
        log.warn('renderer did not answer a quit request in time', { phase, timeoutMs });
        finish(null);
      }, timeoutMs);
      contents.once('destroyed', onGone);
      contents.send(EVENT.quitRequest, { requestId, phase });
    });
  }

  /** A reply counts only from the window it was asked of. */
  receive(sender: WebContents, reply: Reply): void {
    const entry = this.pending.get(reply.requestId);
    if (!entry || entry.contentsId !== sender.id) return;
    entry.finish(reply);
  }
}

export type UnsavedChoice = 'save' | 'discard' | 'cancel';

export interface QuitGuardUi {
  promptUnsaved: (
    unsaved: readonly UnsavedFolderCollection[],
    action: 'quit' | 'close'
  ) => Promise<UnsavedChoice>;
  confirmSaveFailures: (
    failures: readonly { name: string; error: string }[],
    action: 'quit' | 'close'
  ) => Promise<'proceed' | 'cancel'>;
}

function dedupeUnsaved(list: readonly UnsavedFolderCollection[]): UnsavedFolderCollection[] {
  const seen = new Map<string, UnsavedFolderCollection>();
  for (const item of list) {
    if (!seen.has(item.collectionId)) seen.set(item.collectionId, item);
  }
  return [...seen.values()];
}

/** What the save phase left unsaved, as named failures. */
function saveFailures(reply: Reply | null): Array<{ name: string; error: string }> {
  if (reply === null) {
    return [{ name: 'A Restura window', error: 'did not finish saving in time' }];
  }
  if (reply.failures && reply.failures.length > 0) return reply.failures;
  if (reply.unsaved.length > 0) {
    return reply.unsaved.map((item) => ({ name: item.name, error: 'still has unsaved changes' }));
  }
  return reply.ok ? [] : [{ name: 'A Restura window', error: 'could not save its changes' }];
}

/**
 * Flush every target, then (when `prompt`) ask about unsaved folder-backed
 * collections and editor drafts. Resolves 'cancel' only on the user's choice; every timeout or
 * missing answer resolves towards closing, never towards a stuck quit.
 */
export async function prepareToClose(
  requester: Pick<QuitRequester, 'ask'>,
  targets: readonly WebContents[],
  options: { prompt: boolean; action: 'quit' | 'close' },
  ui: QuitGuardUi
): Promise<'proceed' | 'cancel'> {
  const flushed = await Promise.all(
    targets.map(async (contents) => ({
      contents,
      reply: await requester.ask(contents, 'flush', FLUSH_TIMEOUT_MS),
    }))
  );
  const holders = flushed.filter(({ reply }) => reply !== null && reply.unsaved.length > 0);
  if (!options.prompt || holders.length === 0) return 'proceed';

  const unsaved = dedupeUnsaved(holders.flatMap(({ reply }) => reply?.unsaved ?? []));
  const choice = await ui.promptUnsaved(unsaved, options.action);
  if (choice === 'cancel') return 'cancel';
  if (choice === 'discard') {
    await Promise.all(
      holders.map(({ contents }) => requester.ask(contents, 'discard', FLUSH_TIMEOUT_MS))
    );
    return 'proceed';
  }

  // One window at a time: windows share the collections, and two saves of the
  // same folder must not run side by side.
  const failures: Array<{ name: string; error: string }> = [];
  for (const { contents } of holders) {
    failures.push(...saveFailures(await requester.ask(contents, 'save', SAVE_TIMEOUT_MS)));
  }
  if (failures.length === 0) return 'proceed';
  return ui.confirmSaveFailures(failures, options.action);
}

// ---------------------------------------------------------------------------
// Native dialogs
// ---------------------------------------------------------------------------

function listNames(names: readonly string[]): string {
  const shown = names.slice(0, 5).map((name) => `• ${name}`);
  if (names.length > shown.length) shown.push(`…and ${names.length - shown.length} more`);
  return shown.join('\n');
}

async function showBox(options: MessageBoxOptions): Promise<number> {
  const parent = BrowserWindow.getFocusedWindow();
  const { response } =
    parent && !parent.isDestroyed()
      ? await dialog.showMessageBox(parent, options)
      : await dialog.showMessageBox(options);
  return response;
}

export const nativeQuitGuardUi: QuitGuardUi = {
  async promptUnsaved(unsaved, action) {
    const first = unsaved[0];
    const verb = action === 'quit' ? 'quitting' : 'closing';
    const folders = unsaved.filter((item) => item.kind !== 'editor').length;
    const what =
      unsaved.length === 1 && first
        ? first.kind === 'editor'
          ? first.name
          : `"${first.name}"`
        : `${unsaved.length} ${folders === unsaved.length ? 'folder collections' : 'items'}`;
    const names = listNames(unsaved.map((item) => item.name));
    const consequence =
      folders === 0
        ? "If you don't save, your changes are lost."
        : folders === unsaved.length
          ? "These collections are stored in folders on disk. If you don't save, your changes are lost and the folders are reloaded next time."
          : "If you don't save, your changes are lost and the collections stored in folders are reloaded from disk next time.";
    const response = await showBox({
      type: 'warning',
      title: 'Unsaved changes',
      message: `Save changes to ${what} before ${verb}?`,
      detail: `${names}\n\n${consequence}`,
      buttons: ['Save', "Don't Save", 'Cancel'],
      defaultId: 0,
      cancelId: 2,
      noLink: true,
    });
    return response === 0 ? 'save' : response === 1 ? 'discard' : 'cancel';
  },
  async confirmSaveFailures(failures, action) {
    const names = listNames(failures.map((failure) => `${failure.name}: ${failure.error}`));
    const response = await showBox({
      type: 'error',
      title: 'Could not save',
      message: 'Some changes could not be saved.',
      detail: `${names}\n\nIf you continue, collection changes stay in Restura and you are asked to keep or discard them next time. A workflow that could not be saved loses its changes.`,
      buttons: ['Cancel', action === 'quit' ? 'Quit Anyway' : 'Close Anyway'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    });
    return response === 1 ? 'proceed' : 'cancel';
  },
};

// ---------------------------------------------------------------------------
// Wiring
// ---------------------------------------------------------------------------

interface GuardState {
  requester: QuitRequester;
  ui: QuitGuardUi;
  /** The app quit passed the handshake. */
  quitApproved: boolean;
  /** An update install is quitting the app: flush only, never hold it on a dialog. */
  updating: boolean;
  quitRunning: boolean;
  /** webContents ids whose close passed the handshake / is running it. */
  closeApproved: Set<number>;
  closing: Set<number>;
}

let guard: GuardState | null = null;

function answeringContents(windows: readonly BrowserWindow[]): WebContents[] {
  if (!guard) return [];
  const { requester } = guard;
  return windows
    .filter((win) => !win.isDestroyed())
    .map((win) => win.webContents)
    .filter((contents) => requester.isReady(contents));
}

/**
 * Install the quit handshake: the `quit:ready` / `quit:reply` IPC and the
 * before-quit guard. Windows opt in with {@link attachQuitGuard}. Not used in
 * the headless MCP shim (no windows).
 */
export function installQuitGuard(ui: QuitGuardUi = nativeQuitGuardUi): void {
  if (guard) return;
  const state: GuardState = {
    requester: new QuitRequester(),
    ui,
    quitApproved: false,
    updating: false,
    quitRunning: false,
    closeApproved: new Set(),
    closing: new Set(),
  };
  guard = state;

  ipcMain.handle(
    IPC.quit.ready,
    createValidatedEventHandler(IPC.quit.ready, NoInputSchema, (_input, event) => {
      state.requester.markReady(event.sender);
      return { ok: true as const };
    })
  );
  ipcMain.handle(
    IPC.quit.reply,
    createValidatedEventHandler(IPC.quit.reply, QuitReplySchema, (reply, event) => {
      state.requester.receive(event.sender, reply);
      return { ok: true as const };
    })
  );

  app.on('before-quit', (event) => {
    if (state.quitApproved) return;
    event.preventDefault();
    if (state.quitRunning) return;
    state.quitRunning = true;
    const targets = answeringContents(BrowserWindow.getAllWindows());
    const options = { prompt: !state.updating, action: 'quit' as const };
    void prepareToClose(state.requester, targets, options, state.ui)
      .catch((err: unknown) => {
        log.error('quit handshake failed; quitting anyway', {
          message: err instanceof Error ? err.message : String(err),
        });
        return 'proceed' as const;
      })
      .then((outcome) => {
        state.quitRunning = false;
        if (outcome !== 'proceed') return;
        state.quitApproved = true;
        app.quit();
      });
  });

  // An update install (electron-updater emits this on every platform; on macOS
  // the windows then close before any before-quit) must not be held up by a
  // dialog: windows close unguarded and the quit only flushes. The persisted
  // unsaved marker keeps folder-collection edits for the next launch.
  try {
    autoUpdater.on('before-quit-for-update', () => {
      state.updating = true;
    });
  } catch (err) {
    log.warn('could not watch for update installs', {
      message: err instanceof Error ? err.message : String(err),
    });
  }
}

/**
 * Guard one window's close: flush its renderer first, and when it is the last
 * window ask about unsaved folder-backed collections (other open windows keep
 * the shared state alive, so closing one of several only flushes).
 */
export function attachQuitGuard(win: BrowserWindow): void {
  if (!guard) return;
  const state = guard;
  const id = win.webContents.id;
  win.on('close', (event) => {
    if (state.quitApproved || state.updating || state.closeApproved.has(id)) return;
    if (!state.requester.isReady(win.webContents)) return;
    event.preventDefault();
    if (state.closing.has(id)) return;
    state.closing.add(id);
    const othersOpen = BrowserWindow.getAllWindows().some(
      (other) => other !== win && !other.isDestroyed()
    );
    void prepareToClose(
      state.requester,
      [win.webContents],
      { prompt: !othersOpen, action: 'close' },
      state.ui
    )
      .catch((err: unknown) => {
        log.error('window close handshake failed; closing anyway', {
          message: err instanceof Error ? err.message : String(err),
        });
        return 'proceed' as const;
      })
      .then((outcome) => {
        state.closing.delete(id);
        if (outcome !== 'proceed' || win.isDestroyed()) return;
        state.closeApproved.add(id);
        win.once('closed', () => state.closeApproved.delete(id));
        win.close();
      });
  });
}

/** Test seam: forget the installed guard. */
export function __resetQuitGuardForTests(): void {
  guard = null;
}
