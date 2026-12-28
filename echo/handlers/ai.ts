// echo/handlers/ai.ts
import type { Context } from 'hono';
import { readTextCapped } from '../limits';

const PIECES = ['echo: ', 'hello'];
const TEXT = PIECES.join('');

interface ChatRequest {
  model: string;
  stream: boolean;
  /** OpenAI: send the usage, in a last chunk of its own. */
  includeUsage: boolean;
}

const MAX_MODEL_CHARS = 200;
const TOO_LARGE = 'Request body is over 1 MB';

/** The request, or null when its body is too large. */
async function readChatRequest(c: Context): Promise<ChatRequest | null> {
  const text = await readTextCapped(c.req.raw);
  if (text === null) return null;
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    // Answer with the defaults, as for an empty body.
  }
  const { model, stream, stream_options } = (body ?? {}) as Record<string, unknown>;
  return {
    model: typeof model === 'string' ? model.slice(0, MAX_MODEL_CHARS) : 'echo',
    stream: stream === true,
    includeUsage: (stream_options as { include_usage?: unknown } | null)?.include_usage === true,
  };
}

const OPENAI_USAGE = { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 };

function openAiChunks({ model, includeUsage }: ChatRequest): string[] {
  const created = Math.floor(Date.now() / 1000);
  const chunk = (choices: unknown[], extra: object = {}) =>
    `data: ${JSON.stringify({ id: 'e1', object: 'chat.completion.chunk', created, model, choices, ...extra })}\n\n`;
  const delta = (value: object, finishReason: string | null = null) =>
    chunk([{ index: 0, delta: value, finish_reason: finishReason }]);
  return [
    delta({ role: 'assistant', content: '' }),
    ...PIECES.map((content) => delta({ content })),
    delta({}, 'stop'),
    ...(includeUsage ? [chunk([], { usage: OPENAI_USAGE })] : []),
    'data: [DONE]\n\n',
  ];
}

function anthropicMessage(model: string) {
  return {
    id: 'm1',
    type: 'message',
    role: 'assistant',
    model,
    content: [{ type: 'text', text: TEXT }],
    stop_reason: 'end_turn',
    stop_sequence: null,
    usage: { input_tokens: 5, output_tokens: 2 },
  };
}

function anthropicEvents({ model }: ChatRequest): string[] {
  const event = (data: { type: string; [field: string]: unknown }) =>
    `event: ${data.type}\ndata: ${JSON.stringify(data)}\n\n`;
  return [
    event({
      type: 'message_start',
      message: {
        ...anthropicMessage(model),
        content: [],
        stop_reason: null,
        usage: { input_tokens: 5, output_tokens: 0 },
      },
    }),
    event({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }),
    event({ type: 'ping' }),
    ...PIECES.map((text) =>
      event({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } })
    ),
    event({ type: 'content_block_stop', index: 0 }),
    event({
      type: 'message_delta',
      delta: { stop_reason: 'end_turn', stop_sequence: null },
      usage: { output_tokens: 2 },
    }),
    event({ type: 'message_stop' }),
  ];
}

function streamChunks(chunks: string[], delayMs = 5): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  let i = 0;
  return new ReadableStream({
    async pull(controller) {
      if (i >= chunks.length) {
        controller.close();
        return;
      }
      const chunk = chunks[i++];
      if (chunk === undefined) {
        controller.close();
        return;
      }
      controller.enqueue(encoder.encode(chunk));
      await new Promise((r) => setTimeout(r, delayMs));
    },
  });
}

function sseResponse(stream: ReadableStream<Uint8Array>): Response {
  return new Response(stream, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' },
  });
}

export async function handleOpenAiChat(c: Context): Promise<Response> {
  const fail = c.req.query('fail');
  if (fail === '429') {
    const error = {
      message: 'Rate limited',
      type: 'requests',
      param: null,
      code: 'rate_limit_exceeded',
    };
    return c.json({ error }, 429, { 'Retry-After': '1' });
  }
  if (fail === 'malformed') {
    return sseResponse(streamChunks(['data: {not-json}\n\n']));
  }
  const request = await readChatRequest(c);
  if (!request) {
    const error = { message: TOO_LARGE, type: 'invalid_request_error', param: null, code: null };
    return c.json({ error }, 413);
  }
  if (request.stream) return sseResponse(streamChunks(openAiChunks(request)));
  return c.json({
    id: 'e1',
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model: request.model,
    choices: [
      {
        index: 0,
        message: { role: 'assistant', content: TEXT },
        logprobs: null,
        finish_reason: 'stop',
      },
    ],
    usage: OPENAI_USAGE,
  });
}

export async function handleAnthropicChat(c: Context): Promise<Response> {
  const fail = c.req.query('fail');
  if (fail === '429') {
    const error = { type: 'rate_limit_error', message: 'slow down' };
    return c.json({ type: 'error', error, request_id: 'req_echo' }, 429, { 'Retry-After': '1' });
  }
  if (fail === 'malformed') {
    return sseResponse(streamChunks(['event: content_block_delta\ndata: {not-json}\n\n']));
  }
  const request = await readChatRequest(c);
  if (!request) {
    const error = { type: 'request_too_large', message: TOO_LARGE };
    return c.json({ type: 'error', error, request_id: 'req_echo' }, 413);
  }
  if (request.stream) return sseResponse(streamChunks(anthropicEvents(request)));
  return c.json(anthropicMessage(request.model));
}
