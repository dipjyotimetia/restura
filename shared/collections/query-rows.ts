import type { KeyValue } from '../types';

/**
 * Bruno (`.bru` and OpenCollection YAML) writes a request's query in the URL and
 * again as `query` rows. Restura sends the rows after the URL, so a query kept in
 * both places goes out twice.
 *
 * Every URL pair that an enabled row repeats is taken out of the URL; pairs no row
 * holds stay in it, as typed. Pairs match by key and value first, then by key: when
 * the two disagree on a value, the row wins.
 */
export function dropRepeatedQuery(
  url: string,
  rows: readonly KeyValue[]
): { url: string; params: KeyValue[] } {
  const params = [...rows];
  const hash = url.indexOf('#');
  const fragment = hash === -1 ? '' : url.slice(hash);
  const beforeFragment = hash === -1 ? url : url.slice(0, hash);
  const q = beforeFragment.indexOf('?');
  if (q === -1) return { url, params };

  const unused = new Set([...params.keys()].filter((i) => params[i]?.enabled && params[i]?.key));
  if (unused.size === 0) return { url, params };

  const claim = (test: (row: KeyValue) => boolean): number | undefined => {
    for (const i of unused) {
      const row = params[i];
      if (row && test(row)) {
        unused.delete(i);
        return i;
      }
    }
    return undefined;
  };

  const pairs = beforeFragment
    .slice(q + 1)
    .split('&')
    .map((text) => {
      const eq = text.indexOf('=');
      return {
        text,
        key: decode(eq === -1 ? text : text.slice(0, eq)),
        value: eq === -1 ? '' : text.slice(eq + 1),
        nameOnly: eq === -1,
      };
    });
  const afterExact = pairs.filter(({ key, value, nameOnly }) => {
    const row = claim((r) => decode(r.key) === key && decode(r.value) === decode(value));
    if (row === undefined) return true;
    // Same value, but `%2B` in the URL and `+` in the row are different on the wire.
    // `nameOnly` keeps `?wsdl` from going out as `?wsdl=`.
    params[row] = {
      ...(params[row] as KeyValue),
      value: wireValue(value),
      ...(nameOnly ? { nameOnly } : {}),
    };
    return false;
  });
  const left = afterExact.filter(({ key }) => claim((r) => decode(r.key) === key) === undefined);
  if (left.length === pairs.length) return { url, params };

  const query = left
    .map((pair) => pair.text)
    .filter(Boolean)
    .join('&');
  return { url: beforeFragment.slice(0, q) + (query ? `?${query}` : '') + fragment, params };
}

/** `%20` reads better as a space in the table and goes out as `%20` again. */
function wireValue(value: string): string {
  return value.replace(/%20/g, ' ').replace(/%26/g, '&').replace(/%23/g, '#');
}

function decode(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}
