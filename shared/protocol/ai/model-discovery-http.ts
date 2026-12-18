// shared/protocol/ai/model-discovery-http.ts
/**
 * The one GET every model-discovery adapter goes through: provider auth
 * headers, a per-request deadline, bounded reads and secret-scrubbed errors.
 */
import type { Fetcher } from '@shared/protocol/types';
import { readBoundedText, readErrorPreview } from './bounded-read';
import type { AwsRequestSigner } from './provider-routes';
import { scrubProviderError, scrubSecretText } from './redaction';
import type { Provider } from './types';

export interface DiscoverArgs {
  provider: Provider;
  /** Resolved base URL (no trailing slash needed; normalised here). */
  baseUrl: string;
  apiKey?: string;
  fetcher: Fetcher;
  signal?: AbortSignal;
  /** Per-request deadline; defaults to {@link MODEL_DISCOVERY_TIMEOUT_MS}. */
  timeoutMs?: number;
  /**
   * Bedrock only: the fetcher for the control-plane host
   * (`bedrock.{region}.amazonaws.com`), which lists models. `fetcher` stays
   * pinned to the runtime host. Without it, Bedrock discovery uses `fetcher`.
   */
  controlPlaneFetcher?: Fetcher;
  /** Bedrock IAM credentials: the SigV4 signer (desktop injects the smithy one). */
  awsSigner?: AwsRequestSigner;
}

/** A discovery GET against a hung or blackholed host must not wait forever. */
export const MODEL_DISCOVERY_TIMEOUT_MS = 15_000;

/** Auth headers for a discovery GET. Bedrock signs per request, so it adds none here. */
function authHeaders(args: DiscoverArgs): Record<string, string> {
  // OpenRouter's public /v1/models endpoint is also accessible without auth
  // (rate-limited); the auth header is only sent when an apiKey is present.
  if (!args.apiKey || args.provider === 'bedrock') return {};
  if (args.provider === 'anthropic') {
    return { 'x-api-key': args.apiKey, 'anthropic-version': '2023-06-01' };
  }
  if (args.provider === 'azure-openai') return { 'api-key': args.apiKey };
  if (args.provider === 'gemini') return { 'x-goog-api-key': args.apiKey };
  return { Authorization: `Bearer ${args.apiKey}` };
}

export interface FetchJsonOptions {
  /** Headers added after the provider's auth headers (a SigV4 signature). */
  headers?: Record<string, string>;
  /** Overrides `args.fetcher` (Bedrock's control plane). */
  fetcher?: Fetcher;
  /** Extra hint appended to a non-2xx error. */
  hint?: (status: number) => string | undefined;
}

export async function fetchJson(
  url: string,
  args: DiscoverArgs,
  options: FetchJsonOptions = {}
): Promise<unknown> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...authHeaders(args),
    ...options.headers,
  };
  const timeoutMs = args.timeoutMs ?? MODEL_DISCOVERY_TIMEOUT_MS;
  const timeout = AbortSignal.timeout(timeoutMs);
  const fetcher = options.fetcher ?? args.fetcher;
  let res: Awaited<ReturnType<Fetcher>>;
  try {
    res = await fetcher({
      url,
      method: 'GET',
      headers,
      body: undefined,
      signal: args.signal ? AbortSignal.any([args.signal, timeout]) : timeout,
    });
  } catch (e) {
    if (timeout.aborted && !args.signal?.aborted) {
      throw new Error(`Model discovery timed out after ${timeoutMs}ms`);
    }
    if (e instanceof Error && e.name === 'AbortError') throw e;
    // Transport errors can quote the request headers, key included.
    throw new Error(scrubSecretText(e instanceof Error ? e.message : String(e), args.apiKey));
  }
  if (res.status < 200 || res.status >= 300) {
    let detail = '';
    try {
      detail = await readErrorPreview(res);
    } catch {
      detail = '';
    }
    const hint = options.hint?.(res.status);
    throw new Error(
      `Model discovery failed (${res.status}): ${scrubProviderError(detail, args.apiKey, 300)}${hint ? ` ${hint}` : ''}`
    );
  }
  const raw = await readBoundedText(res);
  try {
    return JSON.parse(raw);
  } catch {
    throw new Error('Model discovery returned malformed JSON.');
  }
}
