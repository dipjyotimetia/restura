/**
 * Browser sign-in for a request's OAuth 2.0 authorization-code grant.
 *
 * Main opens the system browser and receives the redirect on a one-shot
 * 127.0.0.1 listener (RFC 8252, shared with MCP OAuth). The renderer built the
 * authorization URL and keeps the PKCE verifier; it gets the code back and
 * exchanges it like every other grant, through the app's guarded HTTP transport
 * with the request's TLS and proxy settings.
 */

import { BrowserWindow, ipcMain, shell, type WebContents } from 'electron';
import { z } from 'zod';
import { IPC } from '../../shared/channels';
import type { OAuthSignInResult } from '../../types/electron-api';
import { createKeyedRateLimiter, rateLimited } from '../ipc/ipc-rate-limiter';
import { createValidatedEventHandler, NoInputSchema } from '../ipc/ipc-validators';
import { getExecutionPolicy } from './execution-policy';
import { assertOAuthEndpointUrl } from './mcp-oauth-fetch';
import { parseLoopbackRedirect, startLoopbackReceiver } from './mcp-oauth-loopback';

// Receipt only: sign-in completes after the code is exchanged for a token.
const RECEIPT_PAGE = {
  title: 'Sign-in received',
  body: 'You can close this window and return to Restura.',
} as const;

const SignInSchema = z
  .object({
    authorizationUrl: z.string().min(1).max(8192),
    tokenUrl: z.string().min(1).max(4096),
    state: z.string().min(16).max(256),
    redirectUri: z.string().max(2048).optional(),
  })
  .strict();

export type OAuthSignInInput = z.infer<typeof SignInSchema>;

interface SignInDeps {
  signal: AbortSignal;
  openBrowser: (url: string) => Promise<void>;
  timeoutMs?: number;
}

function originOf(url: string): string | undefined {
  try {
    return new URL(url).origin;
  } catch {
    return undefined;
  }
}

/**
 * RFC 9207: a response that names its issuer must name one of the two servers
 * the user configured, or a code from another server would go to this token URL
 * (mix-up attack). The editor has no issuer field, so origins are compared.
 */
function assertIssuer(params: URLSearchParams, authorizationUrl: URL, tokenUrl: string): void {
  const issuers = params.getAll('iss');
  if (issuers.length === 0) return;
  const issuer = issuers.length === 1 ? originOf(issuers[0] ?? '') : undefined;
  if (!issuer || (issuer !== authorizationUrl.origin && issuer !== originOf(tokenUrl))) {
    throw new Error('The sign-in response came from a different server, so it was not used');
  }
}

/** One sign-in: resolves with the code and the redirect URI it was issued for. */
export async function signInWithBrowser(
  input: OAuthSignInInput,
  { signal, openBrowser, timeoutMs }: SignInDeps
): Promise<{ code: string; redirectUri: string }> {
  const url = assertOAuthEndpointUrl(input.authorizationUrl, getExecutionPolicy().security);
  const typedRedirect = input.redirectUri?.trim();
  const fixed = typedRedirect ? parseLoopbackRedirect(typedRedirect) : undefined;
  const receiver = await startLoopbackReceiver({
    ...(fixed && { port: fixed.port, path: fixed.url.pathname }),
    ...(timeoutMs !== undefined && { timeoutMs }),
    signal,
    successPage: RECEIPT_PAGE,
  }).catch((error: NodeJS.ErrnoException) => {
    throw error.code === 'EADDRINUSE'
      ? new Error(`Port ${fixed?.port} of the redirect URI is in use by another program`)
      : error;
  });
  try {
    // As typed: the server compares it with the registered address exactly.
    const redirectUri = typedRedirect || receiver.redirectUrl;
    url.searchParams.set('redirect_uri', redirectUri);
    url.searchParams.set('state', input.state);
    const callback = receiver.waitForCallback(input.state);
    // A failed browser launch closes the receiver before the callback is awaited.
    callback.catch(() => undefined);
    await openBrowser(url.href);
    const params = await callback;
    assertIssuer(params, url, input.tokenUrl);
    const [code, ...others] = params.getAll('code');
    if (!code || others.length > 0) throw new Error('The sign-in response was malformed');
    return { code, redirectUri };
  } finally {
    // Closing at once would cut off the page the browser is about to show.
    setImmediate(() => receiver.close());
  }
}

export const requestOAuthRateLimiter = createKeyedRateLimiter(30, 60_000);

/** The sign-in each window waits for. A new one replaces it. */
const active = new Map<number, AbortController>();

async function signIn(input: OAuthSignInInput, sender: WebContents): Promise<OAuthSignInResult> {
  active.get(sender.id)?.abort();
  const controller = new AbortController();
  active.set(sender.id, controller);
  const abort = () => controller.abort();
  sender.once('destroyed', abort);
  try {
    const result = await signInWithBrowser(input, {
      signal: controller.signal,
      openBrowser: (url) => shell.openExternal(url, { activate: true }),
    });
    const window = BrowserWindow.fromWebContents(sender);
    if (window && !window.isDestroyed()) {
      if (window.isMinimized()) window.restore();
      window.focus();
    }
    return { ok: true, ...result };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'Sign-in failed' };
  } finally {
    sender.removeListener('destroyed', abort);
    if (active.get(sender.id) === controller) active.delete(sender.id);
  }
}

export function registerRequestOAuthIPC(): void {
  ipcMain.handle(
    IPC.oauth.signIn,
    rateLimited(
      requestOAuthRateLimiter,
      createValidatedEventHandler(IPC.oauth.signIn, SignInSchema, (input, event) =>
        signIn(input, event.sender)
      )
    )
  );
  ipcMain.handle(
    IPC.oauth.cancelSignIn,
    createValidatedEventHandler(IPC.oauth.cancelSignIn, NoInputSchema, (_input, event) => {
      active.get(event.sender.id)?.abort();
    })
  );
}

export function stopRequestOAuth(): void {
  for (const controller of active.values()) controller.abort();
}
