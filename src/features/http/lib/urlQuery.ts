import type { KeyValue } from '@/types';

/**
 * Two-way sync between the URL bar text and the request's params table.
 *
 * Persisted shape is unchanged: `request.url` holds everything except the
 * query (importers already strip it), and `request.params` holds the query
 * rows that the executor appends at send time. The URL bar *displays*
 * `url + enabled params`, and editing it splits the text back into the two.
 * Disabled rows never appear in the URL, so a URL edit leaves them alone.
 */

interface SplitUrl {
  base: string;
  query: string;
  hash: string;
}

export function splitUrl(url: string): SplitUrl {
  const hashAt = url.indexOf('#');
  const hash = hashAt === -1 ? '' : url.slice(hashAt);
  const beforeHash = hashAt === -1 ? url : url.slice(0, hashAt);
  const queryAt = beforeHash.indexOf('?');
  if (queryAt === -1) return { base: beforeHash, query: '', hash };
  return { base: beforeHash.slice(0, queryAt), query: beforeHash.slice(queryAt + 1), hash };
}

// Values are stored as typed — escapes included — because the executor sends
// them as typed (Postman behaviour): `%2B` stays `%2B` on the wire, `+` stays
// `+`. Decoding here would turn a pasted `%2B` into a `+` the server reads as a
// space. Only the escapes `encodePart` writes are undone (`%26`, `%23`, and `%3D`
// in a key): the executor writes them again, so the wire bytes are unchanged.
function decodePart(text: string, isKey: boolean): string {
  const out = text.replace(/%26/g, '&').replace(/%23/g, '#');
  return isKey ? out.replace(/%3D/gi, '=') : out;
}

// Escape only what would otherwise change how the text re-parses, so the bar
// stays readable and {{vars}} tokens are untouched (the executor's
// `encodeQueryComponent` applies the same rule on the wire).
function encodePart(text: string, isKey: boolean): string {
  const out = text
    .replace(/&/g, '%26')
    .replace(/#/g, '%23')
    // The bar trims what is typed at its end; a value may end in spaces.
    .replace(/ +$/, encodeURIComponent);
  return isKey ? out.replace(/=/g, '%3D') : out;
}

export function parseQuery(query: string): Pair[] {
  if (!query) return [];
  return query
    .split('&')
    .filter((pair) => pair !== '')
    .map((pair) => {
      const eq = pair.indexOf('=');
      if (eq === -1) return { key: decodePart(pair, true), value: '', nameOnly: true };
      return {
        key: decodePart(pair.slice(0, eq), true),
        value: decodePart(pair.slice(eq + 1), false),
      };
    });
}

function serializeQuery(params: ReadonlyArray<Pair>): string {
  return params
    .map(({ key, value, nameOnly }) =>
      value === '' && nameOnly
        ? encodePart(key, true)
        : `${encodePart(key, true)}=${encodePart(value, false)}`
    )
    .join('&');
}

/** Whether both stand for the same text in the URL. */
function sameInUrl(a: Pair | undefined, b: Pair | undefined): boolean {
  return a !== undefined && b !== undefined && serializeQuery([a]) === serializeQuery([b]);
}

/** The text the URL bar shows: stored URL plus every enabled, keyed param. */
export function buildDisplayUrl(url: string, params: ReadonlyArray<KeyValue>): string {
  const { base, query, hash } = splitUrl(url);
  const fromParams = serializeQuery(params.filter((p) => p.enabled && p.key));
  const fullQuery = [query, fromParams].filter(Boolean).join('&');
  return `${base}${fullQuery ? `?${fullQuery}` : ''}${hash}`;
}

type Pair = Pick<KeyValue, 'key' | 'value' | 'nameOnly'>;

/** `row` holding what the URL says; one with a `=` loses its name-only mark. */
function withPair(row: KeyValue, pair: Pair): KeyValue {
  const { nameOnly: _was, ...rest } = row;
  return { ...rest, ...pair };
}

/**
 * Whether `pair` is `row` with one side edited, so the row should survive the
 * edit. On another URL (a paste) an equal value alone says nothing.
 */
function isEditOf(row: KeyValue, pair: Pair, sameBase: boolean): boolean {
  if (pair.key === row.key) return true;
  if (!sameBase) return false;
  if (pair.value === row.value) return true;
  // The `=` before a value whose key is already deleted went too: `?=x` to `?x`.
  return !row.key && pair.key === row.value && !pair.value;
}

/**
 * Which pair each params row became (row index → pair index). Typing changes one
 * pair at a time, so when only one differs the rows match by position: that is
 * what keeps a row whose key is being retyped. Otherwise rows match by key, in
 * order, and rows left without a key by an unfinished edit match by value.
 */
function matchPairs(
  params: ReadonlyArray<KeyValue>,
  pairs: ReadonlyArray<Pair>,
  sameBase: boolean
) {
  const enabled = [...params.keys()].filter((i) => params[i]?.enabled);
  const keyed = enabled.filter((i) => params[i]?.key);
  const withValue = enabled.filter((i) => params[i]?.key || params[i]?.value);

  for (const shown of [withValue, keyed]) {
    if (shown.length !== pairs.length) continue;
    const edited = shown.filter((row, i) => !sameInUrl(params[row], pairs[i]));
    if (edited.length > 1) continue;
    const [row] = edited;
    const was = row === undefined ? undefined : params[row];
    const is = row === undefined ? undefined : pairs[shown.indexOf(row)];
    if (was && is && !isEditOf(was, is, sameBase)) continue;
    return new Map(shown.map((index, i) => [index, i]));
  }

  const matched = new Map<number, number>();
  const used = new Set<number>();
  const keyless = sameBase ? withValue.filter((i) => !params[i]?.key) : [];
  for (const index of [...keyed, ...keyless]) {
    const row = params[index];
    const pair = pairs.findIndex(
      (p, i) => !used.has(i) && (row?.key ? p.key === row.key : p.value === row?.value)
    );
    if (pair === -1) continue;
    used.add(pair);
    matched.set(index, pair);
  }
  return matched;
}

/**
 * Split URL-bar text into the stored `url` (no query) and an updated params
 * list, in the order of the URL. A row that is still in the URL keeps its id and
 * description, also while its key is being retyped; enabled rows no longer there
 * are removed; disabled rows and rows without a key stay after the row they followed.
 * `previousUrl` is the URL `params` belong to: when the text is for another one,
 * a param with a different name is a new param, not a renamed row.
 */
export function applyUrlInput(
  input: string,
  params: ReadonlyArray<KeyValue>,
  makeId: () => string,
  previousUrl = input
): { url: string; params: KeyValue[] } {
  const { base, query, hash } = splitUrl(input.trim());
  const pairs = parseQuery(query);
  const matched = matchPairs(params, pairs, base === splitUrl(previousUrl).base);

  const rowOf = new Map([...matched].map(([row, pair]) => [pair, row]));
  // Each row with its old place, so the rows below find the one they followed.
  const next: Array<{ row: KeyValue; was: number }> = [];
  pairs.forEach((pair, i) => {
    if (!pair.key && !pair.value) return;
    const was = rowOf.get(i) ?? -1;
    const row = params[was];
    if (!row) next.push({ row: { id: makeId(), ...pair, enabled: true }, was });
    else next.push({ row: sameInUrl(row, pair) ? row : withPair(row, pair), was });
  });
  params.forEach((row, was) => {
    if (matched.has(was) || (row.enabled && row.key)) return;
    let after = -1;
    for (let i = was - 1; i >= 0 && after === -1; i--) after = next.findIndex((n) => n.was === i);
    next.splice(after + 1, 0, { row, was });
  });

  return { url: `${base}${hash}`, params: next.map(({ row }) => row) };
}

/** A pasted URL-bar value that should be imported as a whole request. */
export function looksLikeCurl(text: string): boolean {
  // Documentation puts comment lines above a command and a `$` prompt before it.
  return /^(?:\s*#[^\n]*\n)*\s*(?:[$%]\s+)?curl(\.exe)?\s/i.test(text);
}
