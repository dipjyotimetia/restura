/** Builds the console entry for one HTTP send: interactive, streamed or from a collection run. */
import { graphqlEnvelopeFromBody } from '@shared/graphql/wire';
import { buildRequestBody } from '@shared/protocol/body-builder';
import { applyBodyDefaultHeaders, buildProxyBody } from '@shared/protocol/request-spec';
import type { RequestEvidence } from '@/features/http/lib/requestEvidence';
import { buildDisplayUrl } from '@/features/http/lib/urlQuery';
import {
  type CapturedRequestBody,
  type ConsoleEntry,
  type ConsoleEntryExtra,
  type ConsoleLog,
  type ConsoleTest,
  createConsoleEntry,
} from '@/store/useConsoleStore';
import type { Response as ApiResponse, HttpRequest, RequestBody } from '@/types';

/**
 * Form encoding turns the braces of a `{{variable}}` into %7B%7B…%7D%7D: show it
 * as typed. Only for text built from form rows, where every escape is valid.
 */
const keepVariables = (text: string): string =>
  text.replace(/%7B%7B([^&=]+?)%7D%7D/gi, (encoded, name: string) => {
    try {
      return `{{${decodeURIComponent(name.replaceAll('+', ' '))}}}`;
    } catch {
      return encoded;
    }
  });

/**
 * The body as the console shows it, with the Content-Type the proxy sends for
 * it. `{{variables}}` stay as typed, so no secret value lands in the log.
 */
export function captureRequestBody(body: RequestBody, method = 'POST'): CapturedRequestBody {
  if (body.type === 'graphql') {
    if (method.toUpperCase() === 'GET') return {}; // the URL carries the operation
    let text = body.raw ?? '';
    try {
      text = JSON.stringify(graphqlEnvelopeFromBody(body));
    } catch {
      // Invalid variables JSON: the send is refused, so show what was typed.
    }
    return { type: 'json', text, contentType: 'application/json' };
  }
  const built = buildProxyBody(body, { resolve: (text) => text });
  switch (built.bodyType) {
    case 'none':
      return {};
    case 'form-data':
      return {
        type: 'form-data',
        contentType: 'multipart/form-data',
        formData: (built.formData ?? []).map(({ name, value, filename }) =>
          filename === undefined ? { name, value } : { name, value: '', fileName: filename }
        ),
      };
    case 'binary':
      return { type: 'binary', contentType: 'application/octet-stream' };
    default: {
      const { body: text, contentType } = buildRequestBody(built);
      const fromRows = body.type === 'x-www-form-urlencoded' && Boolean(body.formData?.length);
      const header = contentType ?? applyBodyDefaultHeaders(body.type, {})['Content-Type'];
      return {
        type: body.type,
        ...(typeof text === 'string' && text !== ''
          ? { text: fromRows ? keepVariables(text) : text }
          : {}),
        ...(header ? { contentType: header } : {}),
      };
    }
  }
}

/** The sent headers plus the `Host` the target URL implies. */
function withHost(sent: Record<string, string>, url: string): Record<string, string> {
  if (Object.keys(sent).some((key) => key.toLowerCase() === 'host')) return sent;
  try {
    const { host } = new URL(url);
    return host ? { ...sent, Host: host } : sent;
  } catch {
    return sent; // a template or malformed URL has no host to show
  }
}

export interface HttpConsoleSend {
  request: HttpRequest;
  response: ApiResponse;
  /** What the executor sent; absent when the send was refused before the wire. */
  evidence?: RequestEvidence | undefined;
  /** Best known URL when there is no `evidence`. */
  resolvedUrl?: string;
  logs?: ConsoleLog[];
  tests?: ConsoleTest[] | undefined;
  extra?: Omit<ConsoleEntryExtra, 'resolvedUrl' | 'body'>;
}

export function httpConsoleEntry(send: HttpConsoleSend): Omit<ConsoleEntry, 'id'> {
  const { request, response, evidence, logs = [], tests, extra } = send;
  // Query rows live next to `request.url`, not in it.
  const template = buildDisplayUrl(request.url, request.params);
  const resolvedUrl =
    evidence?.url ??
    (send.resolvedUrl !== undefined
      ? buildDisplayUrl(send.resolvedUrl, request.params)
      : undefined);
  return createConsoleEntry(
    { ...request, url: template },
    response,
    withHost(evidence?.headers ?? {}, resolvedUrl ?? template),
    logs,
    tests,
    'http',
    {
      ...extra,
      body: captureRequestBody(request.body, request.method),
      ...(resolvedUrl !== undefined && { resolvedUrl }),
    }
  );
}
