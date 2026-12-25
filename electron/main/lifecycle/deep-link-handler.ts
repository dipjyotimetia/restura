import * as path from 'node:path';
import { type DeepLinkAction, type DeepLinkPayload, parseDeepLink } from '@shared/deep-link';
import type { BrowserWindow, WebContents } from 'electron';
import { app, ipcMain } from 'electron';
import { z } from 'zod';
import { EVENT, IPC } from '../../shared/channels';
import { createValidatedEventHandler, NoInputSchema } from '../ipc/ipc-validators';

const AcknowledgeSchema = z.object({ deliveryId: z.string().min(1).max(128) }).strict();
const MAX_PENDING_DEEP_LINKS = 32;

/**
 * Holds OS links until the preload listener is installed. A payload remains at
 * the front of the queue until the renderer acknowledges it, so a renderer
 * reload cannot silently lose a link between delivery and React hydration.
 */
export class DeepLinkController {
  private pending: DeepLinkPayload[] = [];
  private fingerprints = new Set<string>();
  /** Every window whose renderer has installed its deep-link listener. */
  private readySenders = new Map<number, WebContents>();
  /** Window that received the head of the queue; only it may acknowledge. */
  private deliveredTo: number | null = null;
  private boundSenderIds = new Set<number>();
  private nextId = 1;

  receive(url: string): void {
    const action = parseDeepLink(url) ?? { kind: 'unreadable' as const };
    if (this.pending.length >= MAX_PENDING_DEEP_LINKS) return;
    const fingerprint = JSON.stringify(action);
    if (this.fingerprints.has(fingerprint)) return;
    const payload: DeepLinkPayload = { ...action, deliveryId: `deep-link-${this.nextId++}` };
    this.pending.push(payload);
    this.fingerprints.add(fingerprint);
    this.flush();
  }

  ready(sender: WebContents): void {
    // Re-insert so iteration order is least- to most-recently ready.
    this.readySenders.delete(sender.id);
    this.readySenders.set(sender.id, sender);
    // `ready` fires on every renderer reload of the same webContents; bind the
    // destroyed listener once per webContents so listeners do not pile up.
    if (!this.boundSenderIds.has(sender.id)) {
      this.boundSenderIds.add(sender.id);
      sender.once('destroyed', () => {
        this.boundSenderIds.delete(sender.id);
        this.readySenders.delete(sender.id);
        if (this.deliveredTo === sender.id) this.deliveredTo = null;
        // The link it was holding goes to a surviving window.
        this.flush();
      });
    }
    // The renderer that just became ready gets the head of the queue when no
    // live window holds it, or when it is the holder reloading (its copy died
    // with the old page), so an unacknowledged link is never lost. A second
    // window that opens while the holder is still hydrating gets nothing:
    // both would apply the link.
    this.flush(sender);
  }

  acknowledge(sender: WebContents, deliveryId: string): void {
    if (this.deliveredTo !== sender.id || this.pending[0]?.deliveryId !== deliveryId) return;
    const delivered = this.pending.shift();
    if (delivered) this.fingerprints.delete(JSON.stringify(withoutDeliveryId(delivered)));
    this.deliveredTo = null;
    this.flush();
  }

  /** Focused ready window when there is one, else the most recently ready live one. */
  private pickTarget(): WebContents | null {
    let fallback: WebContents | null = null;
    for (const contents of this.readySenders.values()) {
      if (contents.isDestroyed()) continue;
      if (contents.isFocused?.()) return contents;
      fallback = contents;
    }
    return fallback;
  }

  /** A live, ready window other than `except` still holds the unacknowledged head. */
  private headHeldElsewhere(except?: WebContents): boolean {
    if (this.deliveredTo === null || this.deliveredTo === except?.id) return false;
    const holder = this.readySenders.get(this.deliveredTo);
    return holder !== undefined && !holder.isDestroyed();
  }

  private flush(preferred?: WebContents): void {
    const next = this.pending[0];
    if (!next) return;
    // Wait for the holder's acknowledgement (or its destruction) rather than
    // sending a second copy of the same link to another window.
    if (this.headHeldElsewhere(preferred)) return;
    const target = preferred && !preferred.isDestroyed() ? preferred : this.pickTarget();
    if (!target) return;
    this.deliveredTo = target.id;
    target.send(EVENT.deepLink, next);
  }
}

function withoutDeliveryId(payload: DeepLinkPayload): DeepLinkAction {
  const { deliveryId: _deliveryId, ...action } = payload;
  return action;
}

export function registerDeepLinkHandler(
  getWindow: () => BrowserWindow | null,
  openWindow?: () => BrowserWindow | null
): DeepLinkController {
  const controller = new DeepLinkController();
  if (process.defaultApp && process.argv.length >= 2) {
    app.setAsDefaultProtocolClient('restura', process.execPath, [path.resolve(process.argv[1]!)]);
  } else {
    app.setAsDefaultProtocolClient('restura');
  }

  // With no window (macOS keeps the app alive after the last one closes) the
  // link would otherwise sit in the queue forever: open one, but only once the
  // app is ready (a window cannot be created earlier; whenReady opens one).
  const restoreAndFocus = () => {
    let win = getWindow();
    if (!win && app.isReady()) win = openWindow?.() ?? null;
    if (win && !win.isDestroyed()) {
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
    }
  };

  const receiveAndFocus = (url: string) => {
    controller.receive(url);
    restoreAndFocus();
  };

  // Windows/Linux cold starts receive the protocol URL as an argv entry before
  // any BrowserWindow or renderer exists; enqueue it now for the first ready.
  for (const arg of process.argv) if (arg.startsWith('restura://')) controller.receive(arg);

  app.on('open-url', (event, url) => {
    event.preventDefault();
    receiveAndFocus(url);
  });
  app.on('second-instance', (_event, argv) => {
    // A plain relaunch carries no restura:// argument but must still surface
    // the running app.
    for (const arg of argv) if (arg.startsWith('restura://')) controller.receive(arg);
    restoreAndFocus();
  });

  ipcMain.handle(
    IPC.deepLink.ready,
    createValidatedEventHandler(IPC.deepLink.ready, NoInputSchema, (_input, event) => {
      controller.ready(event.sender);
      return { ok: true as const };
    })
  );
  ipcMain.handle(
    IPC.deepLink.acknowledge,
    createValidatedEventHandler(
      IPC.deepLink.acknowledge,
      AcknowledgeSchema,
      ({ deliveryId }, event) => {
        controller.acknowledge(event.sender, deliveryId);
        return { ok: true as const };
      }
    )
  );
  return controller;
}

// Test seam: tests exercise the same parser and acknowledgement queue as OS events.
export const __test_parseDeepLink = parseDeepLink;
