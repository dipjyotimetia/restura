/**
 * What a send leaves behind for the console: the URL with its query and the
 * headers, as sent, except that a value known to be secret is masked. The
 * console's own redaction goes by name; this step knows where a value came from
 * (a `{{secret}}` variable, an API key under any name), which names cannot tell.
 */
import { encodeSegment } from '@shared/protocol/path-variables';
import {
  appendQueryPairs,
  authHeaderNames,
  isSendableRow,
  type QueryPair,
} from '@shared/protocol/request-spec';
import { scanVariableTokens } from '@shared/variables/tokens';
import { CONSOLE_REDACTED } from '@/lib/shared/console-sanitization';
import { escapeRegExp } from '@/lib/shared/escapeRegExp';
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
  /** The variables the request resolved with; the values of `secretNames` are masked in any text. */
  variables: Readonly<Record<string, string>>;
  /** Resolves text in the request's scope. */
  resolve?: (text: string) => string;
  encode: boolean;
}

/**
 * Masks the values of secret variables inside text that is already resolved (a
 * URL path, a GraphQL GET row), where no `{{name}}` is left to go by. Each value
 * is matched as stored and as resolved (it may hold other variables), in every
 * encoding the URL builders use.
 */
export function secretValueMasker(
  secretNames: readonly string[],
  variables: Readonly<Record<string, string>>,
  resolve: (text: string) => string = (text) => text
): (text: string) => string {
  const forms = new Set<string>();
  for (const name of secretNames) {
    const value = Object.hasOwn(variables, name) ? variables[name] : undefined;
    // A value that is itself a token is a desktop handle: nothing to hide.
    if (!value || value === `{{${name}}}`) continue;
    for (const plain of [value, resolvedOr(value, `{{${name}}}`, resolve)]) {
      for (const text of [plain, JSON.stringify(plain).slice(1, -1)]) {
        const valid = text.toWellFormed();
        forms.add(text).add(encodeURI(valid)).add(encodeURIComponent(valid));
        forms.add(encodeSegment(text, true)).add(encodeSegment(text, false));
      }
    }
  }
  forms.delete('');
  if (forms.size === 0) return (text) => text;
  // One pass, longest first: a value holding another is masked whole, and a
  // short value never rewrites a mask already written.
  const pattern = [...forms].sort((a, b) => b.length - a.length).map(escapeRegExp);
  const matcher = new RegExp(pattern.join('|'), 'g');
  return (text) => text.replace(matcher, CONSOLE_REDACTED);
}

/** A refused reference fails the send itself; the stored value is masked either way. */
function resolvedOr(fallback: string, token: string, resolve: (text: string) => string): string {
  try {
    const resolved = resolve(token);
    return resolved === token ? fallback : resolved;
  } catch {
    return fallback;
  }
}

export function buildRequestEvidence(input: RequestEvidenceInput): RequestEvidence {
  const secrets = new Set(input.secretNames);
  const mask = secretValueMasker(input.secretNames, input.variables, input.resolve);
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
    if ((secret || key === apiKeyParam) && Object.hasOwn(input.params, key)) return;
    const name = mask(key); // `?{{sasToken}}` is a row whose name is the secret
    // Under a masked name the console can't tell a credential any more.
    if (secret || name !== key) pairs.push([name, CONSOLE_REDACTED, true]);
    else pairs.push(pair[2] ? [name, mask(pair[1]), true] : [name, mask(pair[1])]);
  });
  for (const key of Object.keys(input.params)) pairs.push([mask(key), CONSOLE_REDACTED, true]);

  const maskedHeaders = new Set(
    [
      ...authHeaderNames(input.auth),
      ...input.headerRows.filter(holdsSecret).map((row) => row.key),
    ].map((name) => name.toLowerCase())
  );
  return {
    url: appendQueryPairs(mask(input.url), pairs, { encode: input.encode }),
    headers: Object.fromEntries(
      Object.entries(input.headers).map(([name, value]) => [
        mask(name),
        maskedHeaders.has(name.toLowerCase()) || mask(name) !== name
          ? CONSOLE_REDACTED
          : mask(value),
      ])
    ),
  };
}
