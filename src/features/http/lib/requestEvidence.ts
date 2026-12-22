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
  /** The variables the request resolved with; the values of `secretNames` are masked in any text. */
  variables: Readonly<Record<string, string>>;
  encode: boolean;
}

/**
 * Masks the values of secret variables inside text that is already resolved (a
 * URL path, a GraphQL GET row), where no `{{name}}` is left to go by. Each value
 * is matched plain, inside a JSON string and percent-encoded.
 */
export function secretValueMasker(
  secretNames: readonly string[],
  variables: Readonly<Record<string, string>>
): (text: string) => string {
  const forms = new Set<string>();
  for (const name of secretNames) {
    const value = Object.hasOwn(variables, name) ? variables[name] : undefined;
    // A value that is itself a token is a desktop handle: nothing to hide.
    if (!value || value === `{{${name}}}`) continue;
    for (const form of [value, JSON.stringify(value).slice(1, -1)]) {
      forms.add(form).add(encodeURI(form.toWellFormed()));
      forms.add(encodeURIComponent(form.toWellFormed()));
    }
  }
  // Longest first, so a value that contains another one is masked whole.
  const ordered = [...forms].sort((a, b) => b.length - a.length);
  return (text) => ordered.reduce((out, form) => out.replaceAll(form, CONSOLE_REDACTED), text);
}

export function buildRequestEvidence(input: RequestEvidenceInput): RequestEvidence {
  const secrets = new Set(input.secretNames);
  const mask = secretValueMasker(input.secretNames, input.variables);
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
    pairs.push(secret ? [key, CONSOLE_REDACTED, true] : [key, mask(pair[1]), pair[2]]);
  });
  for (const key of Object.keys(input.params)) pairs.push([key, CONSOLE_REDACTED, true]);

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
        name,
        maskedHeaders.has(name.toLowerCase()) ? CONSOLE_REDACTED : mask(value),
      ])
    ),
  };
}
