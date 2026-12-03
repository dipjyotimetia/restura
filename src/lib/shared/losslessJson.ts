/**
 * Lossless JSON pretty-printer.
 *
 * `JSON.stringify(JSON.parse(text), null, 2)` is lossy: integers beyond 2^53
 * are rounded, `1.0` becomes `1`, `1e3` becomes `1000`, duplicate keys collapse
 * and numeric-looking keys are reordered. This re-indents the token stream
 * instead, copying every string and number literal and every key in its
 * original order, so only whitespace changes. Output matches
 * `JSON.stringify(v, null, indent)` layout (empty containers stay `{}` / `[]`).
 */

/**
 * Re-indent `text` as JSON. Returns `undefined` when `text` is not valid JSON,
 * so callers can fall back to the original text.
 */
export function prettyPrintJsonLossless(text: string, indent = 2): string | undefined {
  // Validate with the platform parser: it is the authority on what is JSON.
  try {
    JSON.parse(text);
  } catch {
    return undefined;
  }
  const pad = ' '.repeat(indent);
  const out: string[] = [];
  let depth = 0;
  let i = 0;
  const n = text.length;
  // True right after an opening bracket, so `{}` / `[]` stay compact.
  let justOpened = false;

  const newline = () => {
    out.push('\n', pad.repeat(depth));
  };

  while (i < n) {
    const ch = text.charAt(i);
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '﻿') {
      i++;
      continue;
    }
    if (ch === '"') {
      let j = i + 1;
      while (j < n) {
        const c = text.charAt(j);
        if (c === '\\') j += 2;
        else if (c === '"') break;
        else j++;
      }
      if (justOpened) {
        newline();
        justOpened = false;
      }
      out.push(text.slice(i, j + 1));
      i = j + 1;
      continue;
    }
    if (ch === '{' || ch === '[') {
      if (justOpened) {
        newline();
      }
      out.push(ch);
      depth++;
      justOpened = true;
      i++;
      continue;
    }
    if (ch === '}' || ch === ']') {
      depth--;
      if (justOpened) {
        justOpened = false;
      } else {
        newline();
      }
      out.push(ch);
      i++;
      continue;
    }
    if (ch === ',') {
      out.push(',');
      newline();
      i++;
      continue;
    }
    if (ch === ':') {
      out.push(': ');
      i++;
      continue;
    }
    // Number / true / false / null literal: copy verbatim.
    let j = i;
    while (j < n && !/[\s,:{}[\]"]/.test(text.charAt(j))) j++;
    if (justOpened) {
      newline();
      justOpened = false;
    }
    out.push(text.slice(i, j));
    i = j;
  }
  return out.join('');
}

/** Pretty-print JSON losslessly, returning `text` unchanged when it isn't JSON. */
export function formatJsonLossless(text: string, indent = 2): string {
  return prettyPrintJsonLossless(text, indent) ?? text;
}
