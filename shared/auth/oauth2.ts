import { z } from 'zod';
import { SECRET_HANDLE_PLACEHOLDER } from '../secrets/secret-ref';

/**
 * RFC 6749 §5.1 token response. Loose: vendor extras (`id_token`, …) pass
 * through. Optional fields with the wrong type are dropped rather than failing
 * the whole token; `expires_in` also accepts a numeric string, which several
 * IdPs send. Only a missing/empty `access_token` rejects the response.
 */
const oauth2TokenResponseSchema = z.looseObject({
  access_token: z.string().min(1),
  token_type: z.string().optional().catch(undefined),
  expires_in: z
    .union([
      z.number(),
      z
        .string()
        .trim()
        .regex(/^\d+(\.\d+)?$/)
        .transform(Number),
    ])
    .optional()
    .catch(undefined),
  refresh_token: z.string().optional().catch(undefined),
  scope: z.string().optional().catch(undefined),
});

export type OAuth2TokenResponse = z.output<typeof oauth2TokenResponseSchema>;

export interface OAuth2FlowConfig {
  grantType: 'authorization_code' | 'client_credentials' | 'password' | 'device_code';
  clientId: string;
  clientSecret?: string;
  tokenUrl: string;
  authorizationUrl?: string;
  /** Explicit device authorization endpoint (RFC 8628 §3.1). Required for device_code grant. */
  deviceAuthorizationUrl?: string;
  redirectUri?: string;
  scope?: string;
  // Password grant
  username?: string;
  password?: string;
}

export interface OAuth2Error {
  error: string;
  error_description?: string;
}

/** Optional transport controls for a token request. Without `fetch` the
 * global fetch is used. The renderer injects one that sends through the app's
 * HTTP transport (Worker / Electron IPC: SSRF guard, no CORS, no renderer CSP);
 * security-sensitive main-side callers inject one that pins DNS and rejects
 * redirects. */
export interface OAuth2TokenRequestOptions {
  fetch?: typeof globalThis.fetch;
  signal?: AbortSignal;
  /**
   * Abort and reject when the token response body exceeds this many bytes.
   * Unset keeps the historical unbounded read for existing callers.
   */
  maxResponseBytes?: number;
}

/** Read a response body as text, failing once it exceeds `maxBytes`. */
async function readBodyCapped(response: Response, maxBytes: number): Promise<string> {
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel().catch(() => undefined);
    throw new OAuth2TokenError('response_too_large', 'Token response exceeded the size limit');
  }
  if (!response.body) return '';
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new OAuth2TokenError('response_too_large', 'Token response exceeded the size limit');
    }
    chunks.push(value);
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(merged);
}

async function readTokenJson(
  response: Response,
  maxResponseBytes: number | undefined
): Promise<unknown> {
  if (maxResponseBytes === undefined) return response.json();
  const text = await readBodyCapped(response, maxResponseBytes);
  try {
    return JSON.parse(text);
  } catch {
    throw new OAuth2TokenError(
      'invalid_response',
      `Token endpoint returned a non-JSON response (${response.status})`
    );
  }
}

/** Carries the machine-readable RFC 6749 error code alongside the human-readable message. */
export class OAuth2TokenError extends Error {
  public readonly errorCode: string;

  constructor(errorCode: string, message: string) {
    super(message);
    this.errorCode = errorCode;
    this.name = 'OAuth2TokenError';
  }
}

/**
 * A stored token sits in an auth field as written text, where a variable token
 * would resolve (ADR-0007), and these fields are later joined into one header, so
 * half a token counts as well. The message holds no value.
 */
export function assertStorableTokens(tokens: {
  access_token?: unknown;
  refresh_token?: unknown;
  token_type?: unknown;
}): void {
  for (const value of [tokens.access_token, tokens.refresh_token, tokens.token_type]) {
    if (typeof value === 'string' && (value.includes('{{') || value.includes('}}'))) {
      throw new OAuth2TokenError(
        'invalid_token_value',
        'The token endpoint returned a value containing a variable reference, so it was not stored.'
      );
    }
  }
}

/**
 * A masked placeholder is what the renderer reads for a secret it may not see
 * (a keychain handle or external reference, ADR-0007). It must never reach a
 * token endpoint as a client secret, password or refresh token.
 */
function assertNoMaskedSecret(params: Record<string, string>): void {
  for (const value of Object.values(params)) {
    if (value === SECRET_HANDLE_PLACEHOLDER) {
      throw new OAuth2TokenError(
        'secret_unavailable',
        'A secret this token request needs is stored where it cannot be read here (desktop keychain or external vault), so the request was not sent.'
      );
    }
  }
}

async function postToken(
  tokenUrl: string,
  params: Record<string, string>,
  options: OAuth2TokenRequestOptions = {}
): Promise<OAuth2TokenResponse> {
  assertNoMaskedSecret(params);
  const body = new URLSearchParams(params).toString();
  const response = await (options.fetch ?? globalThis.fetch)(tokenUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body,
    ...(options.signal ? { signal: options.signal } : {}),
  });

  const parsed = await readTokenJson(response, options.maxResponseBytes);
  // `null`, arrays and primitives are not token responses (and would crash the
  // `in` check below).
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new OAuth2TokenError(
      'invalid_response',
      `Token endpoint returned an invalid response (${response.status})`
    );
  }
  if (!response.ok || 'error' in parsed) {
    const err = parsed as Partial<OAuth2Error>;
    throw new OAuth2TokenError(
      err.error || 'unknown_error',
      err.error_description || err.error || `Token request failed: ${response.status}`
    );
  }

  const result = oauth2TokenResponseSchema.safeParse(parsed);
  if (!result.success) {
    throw new OAuth2TokenError(
      'invalid_response',
      `Token endpoint response did not include an access_token (${response.status})`
    );
  }
  assertStorableTokens(result.data);
  return result.data;
}

export async function fetchClientCredentialsToken(
  config: OAuth2FlowConfig,
  options?: OAuth2TokenRequestOptions
): Promise<OAuth2TokenResponse> {
  const params: Record<string, string> = {
    grant_type: 'client_credentials',
    client_id: config.clientId,
  };
  if (config.clientSecret) params.client_secret = config.clientSecret;
  if (config.scope) params.scope = config.scope;

  return postToken(config.tokenUrl, params, options);
}

export async function fetchPasswordToken(
  config: OAuth2FlowConfig,
  options?: OAuth2TokenRequestOptions
): Promise<OAuth2TokenResponse> {
  if (!config.username || !config.password) {
    throw new Error('Username and password are required for password grant');
  }
  const params: Record<string, string> = {
    grant_type: 'password',
    client_id: config.clientId,
    username: config.username,
    password: config.password,
  };
  if (config.clientSecret) params.client_secret = config.clientSecret;
  if (config.scope) params.scope = config.scope;

  return postToken(config.tokenUrl, params, options);
}

// PKCE helpers
function generateCodeVerifier(): string {
  const array = new Uint8Array(32);
  crypto.getRandomValues(array);
  return btoa(String.fromCharCode(...array))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=/g, '');
}

async function generateCodeChallenge(verifier: string): Promise<string> {
  const encoder = new TextEncoder();
  const data = encoder.encode(verifier);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return btoa(String.fromCharCode(...new Uint8Array(digest)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=/g, '');
}

export async function buildAuthorizationUrl(
  config: OAuth2FlowConfig
): Promise<{ url: string; codeVerifier: string; state: string }> {
  if (!config.authorizationUrl) throw new Error('Authorization URL is required');
  if (!config.redirectUri) throw new Error('Redirect URI is required');

  const state = crypto.randomUUID();
  const codeVerifier = generateCodeVerifier();
  const codeChallenge = await generateCodeChallenge(codeVerifier);

  // `new URL` + searchParams keeps a query the authorization URL already carries
  // (Azure AD B2C `?p=policy`) and appends ours with `&`.
  let url: URL;
  try {
    url = new URL(config.authorizationUrl);
  } catch {
    throw new Error('Authorization URL is not a valid URL');
  }
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('client_id', config.clientId);
  url.searchParams.set('redirect_uri', config.redirectUri);
  url.searchParams.set('state', state);
  url.searchParams.set('code_challenge', codeChallenge);
  url.searchParams.set('code_challenge_method', 'S256');
  if (config.scope) url.searchParams.set('scope', config.scope);

  return { url: url.toString(), codeVerifier, state };
}

export async function exchangeCodeForToken(
  config: OAuth2FlowConfig,
  code: string,
  codeVerifier: string,
  options?: OAuth2TokenRequestOptions
): Promise<OAuth2TokenResponse> {
  if (!config.redirectUri) throw new Error('Redirect URI is required');

  const params: Record<string, string> = {
    grant_type: 'authorization_code',
    client_id: config.clientId,
    code,
    redirect_uri: config.redirectUri,
    code_verifier: codeVerifier,
  };
  if (config.clientSecret) params.client_secret = config.clientSecret;

  return postToken(config.tokenUrl, params, options);
}

export interface DeviceCodeResponse {
  device_code: string;
  user_code: string;
  verification_uri: string;
  verification_uri_complete?: string;
  expires_in: number;
  interval?: number;
}

export async function fetchDeviceCode(
  config: OAuth2FlowConfig,
  options: OAuth2TokenRequestOptions = {}
): Promise<DeviceCodeResponse> {
  // RFC 8628 §3.1 requires a dedicated device_authorization_url published in server metadata.
  // A string-replace on tokenUrl is a heuristic that breaks for non-standard paths.
  if (!config.deviceAuthorizationUrl) {
    throw new Error('Device Authorization URL is required for the device code flow');
  }

  const params: Record<string, string> = { client_id: config.clientId };
  // RFC 8628 §3.1: a confidential client authenticates here as at the token endpoint.
  if (config.clientSecret) params.client_secret = config.clientSecret;
  if (config.scope) params.scope = config.scope;
  assertNoMaskedSecret(params);

  const body = new URLSearchParams(params).toString();
  const response = await (options.fetch ?? globalThis.fetch)(config.deviceAuthorizationUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body,
    ...(options.signal ? { signal: options.signal } : {}),
  });

  if (!response.ok) {
    throw new Error(`Device code request failed: ${response.status}`);
  }

  return response.json() as Promise<DeviceCodeResponse>;
}

export async function pollForDeviceToken(
  config: OAuth2FlowConfig,
  deviceCode: string,
  intervalSeconds = 5,
  maxAttempts = 60,
  options?: OAuth2TokenRequestOptions
): Promise<OAuth2TokenResponse> {
  let interval = intervalSeconds;
  for (let i = 0; i < maxAttempts; i++) {
    await abortableDelay(interval * 1000, options?.signal);

    const params: Record<string, string> = {
      grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
      client_id: config.clientId,
      device_code: deviceCode,
    };
    if (config.clientSecret) params.client_secret = config.clientSecret;

    try {
      return await postToken(config.tokenUrl, params, options);
    } catch (err) {
      // RFC 8628 §3.5 — keep polling on these two codes; any other error is terminal
      if (err instanceof OAuth2TokenError && err.errorCode === 'authorization_pending') {
        continue;
      }
      // RFC 8628 §3.5: slow_down means "and increase the interval by 5 seconds
      // for this and all subsequent requests" — polling at the old rate keeps
      // tripping the server's rate limit.
      if (err instanceof OAuth2TokenError && err.errorCode === 'slow_down') {
        interval += 5;
        continue;
      }
      throw err;
    }
  }

  throw new Error('Device code flow timed out');
}

/** Wait `ms`, rejecting with the signal's reason as soon as it aborts (a cancelled poll). */
function abortableDelay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new Error('Aborted'));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new Error('Aborted'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export interface RefreshTokenConfig {
  clientId: string;
  tokenUrl: string;
  refreshToken: string;
  clientSecret?: string;
  scope?: string;
  /** Transport for the token request (see {@link OAuth2TokenRequestOptions.fetch}). */
  fetch?: typeof globalThis.fetch;
  /** Cap on the token response body (see {@link OAuth2TokenRequestOptions.maxResponseBytes}). */
  maxResponseBytes?: number;
}

export async function fetchRefreshToken(
  config: RefreshTokenConfig,
  signal?: AbortSignal
): Promise<OAuth2TokenResponse> {
  const params: Record<string, string> = {
    grant_type: 'refresh_token',
    client_id: config.clientId,
    refresh_token: config.refreshToken,
  };
  if (config.clientSecret) params.client_secret = config.clientSecret;
  if (config.scope) params.scope = config.scope;
  return postToken(config.tokenUrl, params, {
    ...(config.fetch ? { fetch: config.fetch } : {}),
    ...(config.maxResponseBytes !== undefined ? { maxResponseBytes: config.maxResponseBytes } : {}),
    ...(signal ? { signal } : {}),
  });
}

export function tokenExpiresAt(nowMs: number, expiresInSeconds?: number): number | undefined {
  return expiresInSeconds ? nowMs + expiresInSeconds * 1000 : undefined;
}
