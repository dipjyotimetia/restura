/**
 * What a send leaves behind for the console: the URL with its query and the
 * headers, as sent, except that a value known to be secret is masked. The
 * console's own redaction goes by name; this step knows where a value came from
 * (a `{{secret}}` variable, an API key under any name), which names cannot tell.
 */
import {
  appendQueryPairs,
  authHeaderNames,
  isSendableRow,
  type QueryPair,
} from '@shared/protocol/request-spec';
import { scanVariableTokens } from '@shared/variables/tokens';
import { CONSOLE_REDACTED } from '@/lib/shared/console-sanitization';
import type { AuthConfig, KeyValue } from '@/types';

export interface RequestEvidence {
  url: string;
  headers: Record<string, string>;
}

export interface RequestEvidenceInput {
  /** The resolved URL, before query rows are added. */
  url: string;
  /** The request's query rows (names resolved, values as typed), aligned with `queryPairs`. */
  queryRows: readonly KeyValue[];
  queryPairs: readonly QueryPair[];
  /** Params the transport adds by itself: rows holding a desktop secret, a query API key. */
  params: Record<string, string>;
  headers: Record<string, string>;
  headerRows: readonly KeyValue[];
  auth: AuthConfig | undefined;
  secretNames: readonly string[];
  encode: boolean;
}

export function buildRequestEvidence(input: RequestEvidenceInput): RequestEvidence {
  const secrets = new Set(input.secretNames);
  const holdsSecret = (row: KeyValue | undefined) =>
    row !== undefined &&
    (row.secret === true || scanVariableTokens(row.value).some(({ name }) => secrets.has(name)));

  const sentRows = input.queryRows.filter(isSendableRow);
  const { type, apiKey } = input.auth ?? {};
  const apiKeyParam = type === 'api-key' && apiKey?.in === 'query' ? apiKey.key : undefined;
  const pairs: QueryPair[] = [];
  input.queryPairs.forEach((pair, index) => {
    const [key] = pair;
    const secret = holdsSecret(sentRows[index]);
    // Replaced by the API key, or sent from `params`: added once below.
    if (key === apiKeyParam || (secret && Object.hasOwn(input.params, key))) return;
    pairs.push(secret ? [key, CONSOLE_REDACTED, true] : pair);
  });
  for (const key of Object.keys(input.params)) pairs.push([key, CONSOLE_REDACTED, true]);

  const maskedHeaders = new Set(
    [
      ...authHeaderNames(input.auth),
      ...input.headerRows.filter(holdsSecret).map((row) => row.key),
    ].map((name) => name.toLowerCase())
  );
  return {
    url: appendQueryPairs(input.url, pairs, { encode: input.encode }),
    headers: Object.fromEntries(
      Object.entries(input.headers).map(([name, value]) => [
        name,
        maskedHeaders.has(name.toLowerCase()) ? CONSOLE_REDACTED : value,
      ])
    ),
  };
}
