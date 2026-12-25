import { z } from 'zod';
import { SECRET_HANDLE_PLACEHOLDER } from '../secrets/secret-ref';
import { encodeBasicCredentials } from './basic-credentials';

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

/** The client's identity on a token request (RFC 6749 §2.3.1). */
interface OAuth2ClientConfig {
  clientId: string;
  clientSecret?: string;
  /** Where the id and secret go; `body` when unset. */
  clientAuthentication?: 'body' | 'basic';
}

export interface OAuth2FlowConfig extends OAuth2ClientConfig {
  grantType: 'authorization_code' | 'client_credentials' | 'password' | 'device_code';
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

/**
 * Some servers (GitHub, older Facebook) answer form-encoded, whatever `Accept`
 * says. Undefined when the text holds neither a token nor an error.
 */
function parseFormAnswer(text: string): Record<string, string> | undefined {
  if (/[\s<{]/.test(text)) return undefined;
  const fields = Object.fromEntries(new URLSearchParams(text));
  return fields.access_token || fields.device_code || fields.error ? fields : undefined;
}

/** Read an OAuth endpoint's answer; one that is neither JSON nor form-encoded names its status. */
async function readOAuthAnswer(
  response: Response,
  maxResponseBytes: number | undefined,
  endpoint = 'Token endpoint'
): Promise<unknown> {
  const text =
    maxResponseBytes === undefined
      ? await response.text()
      : await readBodyCapped(response, maxResponseBytes);
  try {
    return JSON.parse(text);
  } catch {
    const form = parseFormAnswer(text);
    if (form) return form;
    throw new OAuth2TokenError(
      'invalid_response',
      response.ok
        ? `${endpoint} returned a non-JSON response (${response.status})`
        : `${endpoint} answered ${`${response.status} ${response.statusText}`.trim()}`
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

/** Plain words for the device-flow errors a server sends without a description. */
const ERROR_TEXT: ReadonlyMap<string, string> = new Map([
  ['access_denied', 'The sign-in was refused.'],
  ['expired_token', 'The code expired before the sign-in was finished. Get a new one.'],
]);

/** One value as `application/x-www-form-urlencoded` text. */
function formEncode(value: string): string {
  return new URLSearchParams([['', value]]).toString().slice(1);
}

/** POST a form to an OAuth endpoint, with the client id and secret where the config puts them. */
function postAsClient(
  url: string,
  client: OAuth2ClientConfig,
  params: Record<string, string>,
  options: OAuth2TokenRequestOptions
): Promise<Response> {
  const { clientId, clientSecret = '' } = client;
  assertNoMaskedSecret({ ...params, clientId, clientSecret });
  const headers: Record<string, string> = {
    'Content-Type': 'application/x-www-form-urlencoded',
    Accept: 'application/json',
  };
  let form = params;
  if (client.clientAuthentication === 'basic') {
    const pair = `${formEncode(clientId)}:${formEncode(clientSecret)}`;
    headers.Authorization = `Basic ${encodeBasicCredentials(pair)}`;
  } else {
    form = {
      ...params,
      client_id: clientId,
      ...(clientSecret ? { client_secret: clientSecret } : {}),
    };
  }
  return (options.fetch ?? globalThis.fetch)(url, {
    method: 'POST',
    headers,
    body: new URLSearchParams(form).toString(),
    ...(options.signal ? { signal: options.signal } : {}),
  });
}

async function postToken(
  config: OAuth2ClientConfig & { tokenUrl: string },
  params: Record<string, string>,
  options: OAuth2TokenRequestOptions = {}
): Promise<OAuth2TokenResponse> {
  const response = await postAsClient(config.tokenUrl, config, params, options);

  const parsed = await readOAuthAnswer(response, options.maxResponseBytes);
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
      err.error_description ||
        ERROR_TEXT.get(err.error ?? '') ||
        err.error ||
        `Token request failed: ${response.status}`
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
  };
  if (config.scope) params.scope = config.scope;

  return postToken(config, params, options);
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
    username: config.username,
    password: config.password,
  };
  if (config.scope) params.scope = config.scope;

  return postToken(config, params, options);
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
    code,
    redirect_uri: config.redirectUri,
    code_verifier: codeVerifier,
  };

  return postToken(config, params, options);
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

  // RFC 8628 §3.1: a confidential client authenticates here as at the token endpoint.
  const response = await postAsClient(
    config.deviceAuthorizationUrl,
    config,
    config.scope ? { scope: config.scope } : {},
    options
  );

  if (!response.ok) {
    throw new Error(`Device code request failed: ${response.status}`);
  }

  const device = (await readOAuthAnswer(
    response,
    options.maxResponseBytes,
    'Device authorization endpoint'
  )) as DeviceCodeResponse;
  // A form-encoded answer holds its numbers as text.
  return {
    ...device,
    expires_in: Number(device.expires_in),
    ...(device.interval !== undefined ? { interval: Number(device.interval) } : {}),
  };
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
      device_code: deviceCode,
    };

    try {
      return await postToken(config, params, options);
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

export interface RefreshTokenConfig extends OAuth2ClientConfig {
  tokenUrl: string;
  refreshToken: string;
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
    refresh_token: config.refreshToken,
  };
  if (config.scope) params.scope = config.scope;
  return postToken(config, params, {
    ...(config.fetch ? { fetch: config.fetch } : {}),
    ...(config.maxResponseBytes !== undefined ? { maxResponseBytes: config.maxResponseBytes } : {}),
    ...(signal ? { signal } : {}),
  });
}

export function tokenExpiresAt(nowMs: number, expiresInSeconds?: number): number | undefined {
  return expiresInSeconds ? nowMs + expiresInSeconds * 1000 : undefined;
}
