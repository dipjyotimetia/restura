// Batch APIs (Anthropic Message Batches, OpenAI Batch): submit many model calls
// at once and collect the answers when the provider finishes, at half price.
// Runtime-neutral like ai-proxy: the backend supplies a pinned Fetcher and the
// resolved key. Request bodies come from the same provider routes the live path
// uses (minus streaming), and every request passes the same secret check.
import type { Fetcher, FetcherResponse } from '@shared/protocol/types';
import { refuseUnredactedSecrets } from './ai-proxy';
import { anthropicBatchLine, openAiBatchLine, parseJsonLines } from './batch-results';
import { readBoundedText, readErrorPreview } from './bounded-read';
import { PROVIDER_ROUTES, resolveBaseUrl } from './provider-routes';
import { scrubProviderError, scrubSecretText } from './redaction';
import type { ChatMessageWire, ChatRequestSpec, CompletionResult, Provider } from './types';

export const BATCH_PROVIDERS = ['anthropic', 'openai'] as const;
export type BatchProvider = (typeof BATCH_PROVIDERS)[number];

export function supportsBatch(provider: Provider | undefined): provider is BatchProvider {
  return provider === 'anthropic' || provider === 'openai';
}

/** Requests per submitted batch (both providers allow far more; evals rarely need it). */
export const MAX_BATCH_REQUESTS = 10_000;
/** Results are held in memory and sent to the renderer whole. */
const MAX_BATCH_RESULTS_BYTES = 128 * 1024 * 1024;
const CUSTOM_ID = /^[A-Za-z0-9_-]{1,64}$/;
/** Provider-issued ids are spliced into URL paths: accept only plain tokens. */
const PROVIDER_ID = /^[A-Za-z0-9_-]{1,128}$/;

export interface BatchItem {
  customId: string;
  messages: ChatMessageWire[];
}

/** Everything about the call except its messages, which vary per item. */
export type BatchSpec = Omit<ChatRequestSpec, 'messages' | 'signal'> & {
  provider: BatchProvider;
};

export type BatchState = 'running' | 'ended' | 'cancelled' | 'expired' | 'failed';

export interface BatchStatus {
  state: BatchState;
  total: number;
  /** Requests answered (successfully or not). */
  done: number;
  failed: number;
  /** Provider's reason for a batch-level failure. */
  detail?: string;
}

export interface BatchConnection {
  fetcher: Fetcher;
  /** Resolved key (never leaves the backend). */
  apiKey: string;
  baseUrlOverride?: string;
  signal: AbortSignal;
}

/** One request body per item, built by the live route without streaming. */
export function buildBatchBodies(
  spec: BatchSpec,
  items: BatchItem[]
): Array<{ customId: string; body: Record<string, unknown> }> {
  if (items.length === 0) throw new Error('A batch needs at least one request.');
  if (items.length > MAX_BATCH_REQUESTS) {
    throw new Error(`A batch holds at most ${MAX_BATCH_REQUESTS} requests.`);
  }
  const seen = new Set<string>();
  return items.map((item) => {
    if (!CUSTOM_ID.test(item.customId) || seen.has(item.customId)) {
      throw new Error('Batch request ids must be unique letters, digits, - or _.');
    }
    seen.add(item.customId);
    const refused = refuseUnredactedSecrets({ ...spec, messages: item.messages });
    if (refused) throw new Error(refused);
    // The key is not part of any body; headers are rebuilt per batch call.
    const built = PROVIDER_ROUTES[spec.provider].buildRequest(
      { ...spec, messages: item.messages },
      ''
    );
    const body = JSON.parse(built.body) as Record<string, unknown>;
    delete body.stream;
    delete body.stream_options;
    return { customId: item.customId, body };
  });
}

function authHeaders(provider: BatchProvider, apiKey: string): Record<string, string> {
  return provider === 'anthropic'
    ? { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' }
    : { Authorization: `Bearer ${apiKey}` };
}

async function send(
  conn: BatchConnection,
  provider: BatchProvider,
  method: 'GET' | 'POST',
  path: string,
  extra: { headers?: Record<string, string>; body?: string } = {}
): Promise<FetcherResponse> {
  let response: FetcherResponse;
  try {
    response = await conn.fetcher({
      url: `${resolveBaseUrl(provider, conn.baseUrlOverride)}${path}`,
      method,
      headers: { ...authHeaders(provider, conn.apiKey), ...extra.headers },
      body: extra.body,
      signal: conn.signal,
    });
  } catch (e) {
    throw new Error(scrubSecretText(e instanceof Error ? e.message : String(e), conn.apiKey));
  }
  if (response.status < 200 || response.status >= 300) {
    let detail = '';
    try {
      detail = await readErrorPreview(response);
    } catch {
      detail = '';
    }
    throw new Error(`Provider ${response.status}: ${scrubProviderError(detail, conn.apiKey, 500)}`);
  }
  return response;
}

async function sendJson(
  conn: BatchConnection,
  provider: BatchProvider,
  method: 'GET' | 'POST',
  path: string,
  extra?: { headers?: Record<string, string>; body?: string }
): Promise<Record<string, unknown>> {
  const text = await readBoundedText(await send(conn, provider, method, path, extra));
  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // fall through
  }
  throw new Error('The provider answered with something other than a JSON object.');
}

function providerId(value: unknown, what: string): string {
  if (typeof value === 'string' && PROVIDER_ID.test(value)) return value;
  throw new Error(`The provider returned no usable ${what}.`);
}

const count = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

/** Submit the batch; returns the provider's batch id. */
export async function submitBatch(
  conn: BatchConnection,
  provider: BatchProvider,
  bodies: Array<{ customId: string; body: Record<string, unknown> }>
): Promise<string> {
  const json = { 'Content-Type': 'application/json' };
  if (provider === 'anthropic') {
    const created = await sendJson(conn, provider, 'POST', '/v1/messages/batches', {
      headers: json,
      body: JSON.stringify({
        requests: bodies.map((b) => ({ custom_id: b.customId, params: b.body })),
      }),
    });
    return providerId(created.id, 'batch id');
  }
  // OpenAI: upload the requests as a JSONL file, then create the batch over it.
  const jsonl = bodies
    .map((b) =>
      JSON.stringify({
        custom_id: b.customId,
        method: 'POST',
        url: '/v1/chat/completions',
        body: b.body,
      })
    )
    .join('\n');
  const boundary = `restura-batch-${Math.random().toString(36).slice(2)}${Date.now()}`;
  const multipart =
    `--${boundary}\r\nContent-Disposition: form-data; name="purpose"\r\n\r\nbatch\r\n` +
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="eval.jsonl"\r\n` +
    `Content-Type: application/jsonl\r\n\r\n${jsonl}\r\n--${boundary}--\r\n`;
  const file = await sendJson(conn, provider, 'POST', '/v1/files', {
    headers: { 'Content-Type': `multipart/form-data; boundary=${boundary}` },
    body: multipart,
  });
  const created = await sendJson(conn, provider, 'POST', '/v1/batches', {
    headers: json,
    body: JSON.stringify({
      input_file_id: providerId(file.id, 'file id'),
      endpoint: '/v1/chat/completions',
      completion_window: '24h',
    }),
  });
  return providerId(created.id, 'batch id');
}

function openAiErrors(batch: Record<string, unknown>): string | undefined {
  const errors = batch.errors as { data?: Array<{ message?: unknown }> } | null | undefined;
  const first = errors?.data?.find((e) => typeof e.message === 'string')?.message;
  return typeof first === 'string' ? first.slice(0, 300) : undefined;
}

export async function getBatchStatus(
  conn: BatchConnection,
  provider: BatchProvider,
  batchId: string
): Promise<BatchStatus> {
  const id = providerId(batchId, 'batch id');
  if (provider === 'anthropic') {
    const b = await sendJson(conn, provider, 'GET', `/v1/messages/batches/${id}`);
    const c = (b.request_counts ?? {}) as Record<string, unknown>;
    const failed = count(c.errored) + count(c.canceled) + count(c.expired);
    const done = count(c.succeeded) + failed;
    const total = done + count(c.processing);
    // `ended` covers cancelled and expired batches too: their per-request
    // results say which; the answered ones are still collected.
    return { state: b.processing_status === 'ended' ? 'ended' : 'running', total, done, failed };
  }
  const b = await sendJson(conn, provider, 'GET', `/v1/batches/${id}`);
  const c = (b.request_counts ?? {}) as Record<string, unknown>;
  const base = {
    total: count(c.total),
    done: count(c.completed) + count(c.failed),
    failed: count(c.failed),
  };
  switch (b.status) {
    case 'completed':
      return { ...base, state: 'ended' };
    case 'cancelled':
      return { ...base, state: 'cancelled' };
    case 'expired':
      return { ...base, state: 'expired' };
    case 'failed': {
      const detail = openAiErrors(b);
      return { ...base, state: 'failed', ...(detail ? { detail } : {}) };
    }
    default:
      return { ...base, state: 'running' };
  }
}

/**
 * Collect every answer, keyed by custom id. A request with no line in the
 * results (cancelled or expired before it ran) is simply absent: the caller
 * reports it as not answered.
 */
export async function getBatchResults(
  conn: BatchConnection,
  provider: BatchProvider,
  model: string,
  batchId: string
): Promise<Record<string, CompletionResult>> {
  const id = providerId(batchId, 'batch id');
  const results: Record<string, CompletionResult> = {};
  const read = async (path: string, parse: typeof anthropicBatchLine) => {
    const text = await readBoundedText(
      await send(conn, provider, 'GET', path),
      MAX_BATCH_RESULTS_BYTES
    );
    for (const line of parseJsonLines(text)) {
      const entry = parse(model, line);
      if (entry) results[entry.customId] = entry.result;
    }
  };
  if (provider === 'anthropic') {
    await read(`/v1/messages/batches/${id}/results`, anthropicBatchLine);
    return results;
  }
  const b = await sendJson(conn, provider, 'GET', `/v1/batches/${id}`);
  // Failed and expired requests are in the error file; read it first so a
  // success line for the same id (never expected) wins.
  if (b.error_file_id) {
    await read(
      `/v1/files/${providerId(b.error_file_id, 'error file id')}/content`,
      openAiBatchLine
    );
  }
  if (b.output_file_id) {
    await read(
      `/v1/files/${providerId(b.output_file_id, 'output file id')}/content`,
      openAiBatchLine
    );
  }
  return results;
}

export async function cancelBatch(
  conn: BatchConnection,
  provider: BatchProvider,
  batchId: string
): Promise<void> {
  const id = providerId(batchId, 'batch id');
  const path =
    provider === 'anthropic' ? `/v1/messages/batches/${id}/cancel` : `/v1/batches/${id}/cancel`;
  await readBoundedText(await send(conn, provider, 'POST', path));
}
