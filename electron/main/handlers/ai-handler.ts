/**
 * AI chat IPC handler. Mirrors the pattern in sse-handler.ts:
 *  - ipc-rate-limiter (per-webContents, .check())
 *  - bindRendererCleanup so a destroyed webContents kills its in-flight streams
 *  - AbortController per streamId for cancellation
 *
 * Renderer flow:
 *  1. Generate a streamId (uuid v4).
 *  2. Call ai.chat(spec) — returns immediately after validation.
 *  3. Subscribe to webContents-scoped channels:
 *       ai:chat:chunk:<streamId> -> ChatStreamEvent
 *       ai:chat:end:<streamId>   -> { reason: 'done' | 'cancelled' | 'error' }
 *  4. Call ai.cancel({streamId}) any time before end.
 */

import { executeAiChat } from '@shared/protocol/ai/ai-proxy';
import { resolveBaseUrl } from '@shared/protocol/ai/provider-routes';
import { truncatedStreamError } from '@shared/protocol/ai/providers/types';
import { type ChatRequestSpec, isLocalProvider, type Provider } from '@shared/protocol/ai/types';
import type { Fetcher } from '@shared/protocol/types';
import { createLogger } from '@shared/runtime/logger';
import { ipcMain } from 'electron';
import { z } from 'zod';
import { EVENT_PREFIX, eventChannel, IPC } from '../../shared/channels';
import { createKeyedRateLimiter } from '../ipc/ipc-rate-limiter';
import { emitTo, errorMessage } from '../ipc/ipc-utils';
import {
  AiChatCancelSchema,
  AiChatRequestSchema,
  assertTrustedSender,
} from '../ipc/ipc-validators';
import { StreamRegistry } from '../ipc/stream-registry';
import { smithyAwsRequestSigner } from '../security/aws-sigv4-smithy';
import { createPinnedFetch, resolveSafeAddress } from '../security/safe-connect';
import { resolveSecretHandle } from '../security/secret-handle-store';
import { makeFetchFetcher } from './fetch-fetcher';

const log = createLogger('ai');

const rateLimiter = createKeyedRateLimiter(30, 60_000); // 30 chat msgs / min / webContents
const MAX_CONCURRENT_STREAMS = 5;

interface ActiveStream {
  streamId: string;
  registryKey: string;
  webContentsId: number;
  abort: AbortController;
  cancelled: boolean;
}

// Registry keys include the creator webContents so equal renderer-generated
// stream IDs in different windows remain independent and cannot act as an
// existence oracle for each other.
const active = new StreamRegistry<ActiveStream>({ dispose: (s) => s.abort.abort() });
// The exact explicitly-cancelled generation may emit its established abort
// error until a successor reserves the same owner-scoped key or it settles.
const cancelledGenerations = new Map<string, ActiveStream>();

function streamRegistryKey(webContentsId: number, streamId: string): string {
  return `${webContentsId}:${streamId}`;
}

/**
 * Resolve the chat provider's base URL and return a DNS-pinned, manual-redirect
 * Fetcher locked to it (`redirect: 'manual'`, dialling the validated IP).
 * Local runtimes (Ollama, openai-compatible) get the local-runtime address
 * policy (loopback + RFC1918, including LAN hostnames; never link-local or
 * metadata) — the same carve-out as the AI Lab (ai-lab-handler.ts), so a model
 * reachable there is reachable here. Cloud providers keep the strict guard and
 * can never target localhost, even via a base-URL override.
 */
async function buildSafeFetcher(provider: Provider, baseUrlOverride?: string): Promise<Fetcher> {
  const local = isLocalProvider(provider);
  const pinned = await resolveSafeAddress(resolveBaseUrl(provider, baseUrlOverride), {
    allowLocalhost: local,
    ...(local ? { localRuntime: true } : {}),
  });
  return makeFetchFetcher({
    redirect: 'manual',
    fetchImpl: createPinnedFetch(pinned.host, pinned.ip),
  });
}

async function resolveSecretFn(handleId: string): Promise<string | undefined> {
  const v = resolveSecretHandle(handleId);
  return typeof v === 'string' ? v : undefined;
}

async function runChat(
  spec: ChatRequestSpec,
  fetcher: Fetcher,
  streamId: string,
  activeStream: ActiveStream
): Promise<void> {
  const chunkChannel = eventChannel(EVENT_PREFIX.ai.chunk, streamId);
  const endChannel = eventChannel(EVENT_PREFIX.ai.end, streamId);
  const isCurrent = () =>
    active.getForOwner(activeStream.registryKey, activeStream.webContentsId) === activeStream;
  try {
    for await (const ev of executeAiChat(
      { ...spec, signal: activeStream.abort.signal },
      fetcher,
      resolveSecretFn,
      // Bedrock (an AI Lab provider the assistant may use) signs with SigV4.
      { awsSigner: smithyAwsRequestSigner }
    )) {
      if (!isCurrent()) return;
      emitTo(activeStream.webContentsId, chunkChannel, ev);
      if (ev.type === 'done') {
        emitTo(activeStream.webContentsId, endChannel, { reason: 'done' });
        return;
      }
    }
    // The orchestrator always ends in `done`; reaching here without one means
    // the stream was cut short, which must not read as a finished answer.
    if (isCurrent()) {
      emitTo(activeStream.webContentsId, chunkChannel, truncatedStreamError());
      emitTo(activeStream.webContentsId, endChannel, { reason: 'error' });
    }
  } catch (e) {
    // Explicit cancellation removes the live entry before abort rejection
    // reaches this catch. Preserve the existing error event for that exact
    // cancelled generation, while replaced/destroyed generations stay silent.
    const isLatestCancellation =
      activeStream.cancelled && cancelledGenerations.get(activeStream.registryKey) === activeStream;
    if (!isCurrent() && !isLatestCancellation) return;
    const msg = e instanceof Error ? e.message : String(e);
    // Persist the main-process trace — the renderer only sees the error event,
    // so without this an upstream/provider failure leaves nothing in main.log.
    log.warn('chat stream failed', { streamId, provider: spec.provider, error: msg });
    emitTo(activeStream.webContentsId, chunkChannel, {
      type: 'error',
      code: 'network',
      message: msg,
    });
    emitTo(activeStream.webContentsId, endChannel, { reason: 'error' });
  } finally {
    if (isCurrent()) active.remove(activeStream.registryKey, activeStream.webContentsId);
    if (cancelledGenerations.get(activeStream.registryKey) === activeStream) {
      cancelledGenerations.delete(activeStream.registryKey);
    }
  }
}

export function registerAiHandlers(): void {
  ipcMain.handle(IPC.ai.chat, async (event, raw: unknown) => {
    assertTrustedSender(IPC.ai.chat, event);
    const parsed = AiChatRequestSchema.safeParse(raw);
    if (!parsed.success) return { ok: false as const, error: z.prettifyError(parsed.error) };

    const senderId = event.sender.id;
    if (!rateLimiter.check(senderId)) {
      return { ok: false as const, error: 'Rate limited. Slow down.' };
    }

    if (active.countForSender(senderId) >= MAX_CONCURRENT_STREAMS) {
      return { ok: false as const, error: 'Too many concurrent AI streams.' };
    }

    const data = parsed.data;
    const registryKey = streamRegistryKey(senderId, data.streamId);
    cancelledGenerations.delete(registryKey);

    // Register the stream + renderer-cleanup listener BEFORE the async
    // buildSafeFetcher await (which does a DNS resolve). add() binds the
    // renderer-destroyed cleanup — as sse-handler does — closing the window
    // where a renderer destroyed mid-connect would leave no teardown attached.
    const activeStream: ActiveStream = {
      streamId: data.streamId,
      registryKey,
      webContentsId: senderId,
      abort: new AbortController(),
      cancelled: false,
    };
    active.add(registryKey, event.sender, activeStream);

    // Validate + DNS-pin the (default or overridden) provider host and get a
    // fetcher locked to it. Replaces the old pre-flight-only string check, which
    // left the default-provider path unpinned and let an overridden host follow a
    // 3xx to a private/metadata address.
    // A Stop that lands during the await removes the entry and records this
    // generation in cancelledGenerations. runChat (whose finally clears that
    // record) never starts, so clear it here and report a quiet cancel rather
    // than an error the user did not cause.
    const settleCancelledBeforeStart = () => {
      const wasCancelled = activeStream.cancelled;
      if (cancelledGenerations.get(registryKey) === activeStream) {
        cancelledGenerations.delete(registryKey);
      }
      return wasCancelled
        ? { ok: false as const, cancelled: true as const, error: 'Cancelled.' }
        : null;
    };

    let fetcher: Fetcher;
    try {
      fetcher = await buildSafeFetcher(data.provider, data.baseUrlOverride);
    } catch (e) {
      const cancelled = settleCancelledBeforeStart();
      if (cancelled) return cancelled;
      if (active.getForOwner(registryKey, senderId) === activeStream) {
        active.remove(registryKey, senderId);
      }
      return { ok: false as const, error: errorMessage(e) };
    }

    // If the renderer went away (or the user pressed Stop) during the await,
    // the entry was already aborted + removed — don't start the stream.
    if (active.getForOwner(registryKey, senderId) !== activeStream) {
      return (
        settleCancelledBeforeStart() ?? {
          ok: false as const,
          error: 'Renderer closed before stream started.',
        }
      );
    }

    const spec: ChatRequestSpec = {
      provider: data.provider,
      model: data.model,
      messages: data.messages,
      // Empty handle ⇒ resolveSecret returns undefined ⇒ no Authorization header
      // (clean key-less request for a local openai-compatible provider).
      apiKeyHandleId: data.apiKeyHandleId ?? '',
      rawMode: data.rawMode,
      ...(data.baseUrlOverride ? { baseUrlOverride: data.baseUrlOverride } : {}),
      ...(data.maxOutputTokens ? { maxOutputTokens: data.maxOutputTokens } : {}),
      ...(data.tools ? { tools: data.tools } : {}),
    };

    // Kick off the stream — do NOT await; the renderer receives events via channels.
    void runChat(spec, fetcher, data.streamId, activeStream);

    return { ok: true as const, streamId: data.streamId };
  });

  ipcMain.handle(IPC.ai.chatCancel, async (event, raw: unknown) => {
    assertTrustedSender(IPC.ai.chatCancel, event);
    const parsed = AiChatCancelSchema.safeParse(raw);
    if (!parsed.success) return { ok: false as const, error: z.prettifyError(parsed.error) };
    const registryKey = streamRegistryKey(event.sender.id, parsed.data.streamId);
    const entry = active.getForOwner(registryKey, event.sender.id);
    if (!entry) return { ok: true as const, alreadyDone: true };
    // cancel() disposes (aborts) + removes; capture webContentsId first so the
    // end event still reaches the renderer after the entry is gone.
    const { webContentsId } = entry;
    entry.cancelled = true;
    cancelledGenerations.set(registryKey, entry);
    active.cancelForOwner(registryKey, event.sender.id);
    emitTo(webContentsId, eventChannel(EVENT_PREFIX.ai.end, parsed.data.streamId), {
      reason: 'cancelled',
    });
    return { ok: true as const };
  });
}

export function unregisterAiHandlers(): void {
  ipcMain.removeHandler(IPC.ai.chat);
  ipcMain.removeHandler(IPC.ai.chatCancel);
  active.disposeAll();
  cancelledGenerations.clear();
}

export const __testing = {
  resolveSecretFn,
  cancelledGenerationCount: () => cancelledGenerations.size,
};
