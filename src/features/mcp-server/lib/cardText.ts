/**
 * Text for an approval card (ADR 0041). Names, URLs, bodies and scripts on a
 * card are written by an agent or an imported document, so a tool cannot put a
 * plain string on one: `PreparedCall` takes only {@link CardText}, and the
 * functions here, the only way to make one, spell out whatever could start a
 * card line of its own, reorder a line, hide in it or push the rest out of view.
 */

import { MAX_AGENT_SCRIPT_CHARS } from '@shared/mcp-server/control-tools';

const HIDDEN = '(value hidden)';

/** Characters of one value a card line shows. */
export const MAX_VALUE_CHARS = 400;
/** The same for a name between “ and ”. No tool accepts a longer name; an import can. */
export const MAX_NAME_CHARS = 200;
/** Characters of a body or script a card shows. No agent script is longer; a label says when a body is. */
export const MAX_BLOCK_CHARS = MAX_AGENT_SCRIPT_CHARS;

/** Checked text. Its non-public member keeps any other object, or a string, from passing for one. */
export class CardText {
  protected readonly checked = true;
  readonly text: string;
  private constructor(text: string) {
    this.text = text;
  }
  /** Only for this module: everywhere else text goes through {@link line} or {@link block}. */
  static of(text: string): CardText {
    return new CardText(text);
  }
  toString(): string {
    return this.text;
  }
  toJSON(): string {
    return this.text;
  }
}

const EMOJI = String.raw`\p{Extended_Pictographic}`;
/** Controls, invisible characters and every blank but the space; not the joiners inside an emoji. */
const UNSEEN = new RegExp(
  `(?!(?<=${EMOJI})\\uFE0F|(?<=${EMOJI}\\uFE0F?|\\p{Emoji_Modifier})\\u200D(?=${EMOJI}))` +
    String.raw`([\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800]|(?! )\p{Zs})\1*`,
  'gu'
);
/** Marks stacked on one letter beyond any real script: they paint over other lines. */
const STACKED_MARKS = /(?<=\p{M}{4})\p{M}+/gu;
/** Longer runs read as the end of the text. Indented JSON stays below this. */
const WIDE_GAP = /[ \t]{41,}/g;
const BLANK_LINES = /\n(?:[ \t]*\n){10,}/g;

function escaped(char: string, count = 1): string {
  const code = `\\u{${(char.codePointAt(0) ?? 0).toString(16)}}`;
  return count > 3 ? `${code}×${count}` : code.repeat(count);
}

function visible(text: string, keep = ''): string {
  return text
    .replace(UNSEEN, (run, char: string) =>
      keep.includes(char) ? run : escaped(char, run.length / char.length)
    )
    .replace(STACKED_MARKS, (marks) => [...marks].map((mark) => escaped(mark)).join(''))
    .replace(WIDE_GAP, (gap) => `(${gap.length} spaces)`);
}

/** `text`, checked and cut to `max`. Cut before the check too: an agent can send megabytes. */
function clipped(text: string, max: number, inQuotes: boolean): string {
  let shown = visible(text.slice(0, max));
  if (inQuotes) shown = shown.replace(/[“”]/g, (quote) => escaped(quote));
  return text.length > max || shown.length > max
    ? `${shown.slice(0, max)}… (${text.length} characters in total)`
    : shown;
}

const RIGHT_TO_LEFT =
  /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc\u{10800}-\u{10fff}\u{1e800}-\u{1efff}]/u;

/** Keeps right-to-left text from swapping places with the words around it. */
function isolated(text: string): string {
  return RIGHT_TO_LEFT.test(text) ? `\u2068${text}\u2069` : text;
}

/**
 * One card line. Each inserted value is checked and cut to size; between “ and ”
 * it is a name, and cannot close the quotes itself.
 */
export function line(
  words: TemplateStringsArray,
  ...values: ReadonlyArray<string | number | CardText>
): CardText {
  const text = words.reduce((before, word, i) => {
    const value = values[i - 1] ?? '';
    if (value instanceof CardText) return before + value.text + word;
    const inQuotes = before.endsWith('“');
    const checked = clipped(String(value), inQuotes ? MAX_NAME_CHARS : MAX_VALUE_CHARS, inQuotes);
    return before + isolated(checked) + word;
  });
  return CardText.of(text);
}

/** `parts` in one line. */
export function join(parts: readonly CardText[]): CardText {
  return CardText.of(parts.map(({ text }) => text).join(', '));
}

function indent(text: string): string {
  return text.replace(/^/gm, '  ');
}

/** A label with `rows` indented below it, or nothing without rows. */
export function group(label: CardText, rows: readonly CardText[]): CardText[] {
  if (rows.length === 0) return [];
  return [CardText.of([`${label}:`, ...rows.map(({ text }) => indent(text))].join('\n'))];
}

/** A body or script: its size, then its text with line breaks kept, indented below the label. */
export function block(label: CardText, text: string | undefined): CardText[] {
  if (!text) return [];
  const size =
    text.length > MAX_BLOCK_CHARS
      ? `first ${MAX_BLOCK_CHARS} of ${text.length} characters`
      : `${text.length} characters`;
  const shown = visible(text.slice(0, MAX_BLOCK_CHARS).replace(/\r\n/g, '\n'), '\n\t').replace(
    BLANK_LINES,
    (gap) => `\n(${(gap.match(/\n/g) ?? []).length - 1} blank lines)\n`
  );
  return [CardText.of(`${label}, ${size}:\n${indent(shown)}`)];
}

/** `name: value`, with the value left out when it is secret. */
export function row(name: string, value: string | null, below: readonly CardText[] = []): CardText {
  const first = value === null ? line`${name}: ${CardText.of(HIDDEN)}` : line`${name}: ${value}`;
  return CardText.of([first.text, ...below.map(({ text }) => indent(text))].join('\n'));
}

interface UrlParts {
  scheme: string;
  /** As the network code reads it, so a look-alike shows as `xn--…`. */
  host: string;
  hasCredentials: boolean;
  /** Path, query and fragment, as written. */
  rest: string;
}

/**
 * Splits a URL where the WHATWG parser does. Its text can suggest another host
 * than the one dialled (`\` ends a host too, `user@` can look like one).
 * Undefined when the host is still a `{{variable}}`, or not a host at all.
 */
function urlParts(url: string): UrlParts | undefined {
  const [, scheme = '', body = ''] = /^([a-z][a-z0-9+.-]*:\/\/)?(.*)$/is.exec(url.trim()) ?? [];
  const special = /^(https?|wss?):/i.test(scheme);
  const afterSlashes = special ? body.replace(/^[\\/\t\n\r]+/, '') : body;
  const end = afterSlashes.search(special ? /[\\/?#]/ : /[/?#]/);
  const authority = (end === -1 ? afterSlashes : afterSlashes.slice(0, end))
    // The parser skips these characters wherever they are.
    .replace(/[\t\n\r]/g, '');
  const at = authority.lastIndexOf('@');
  const written = authority.slice(at + 1);
  // Without a scheme, only the sender knows whether `\` ends the host: left as written.
  if (written.includes('{{') || (scheme === '' && authority.includes('\\'))) return undefined;
  let hostname: string;
  try {
    // Every host is read as an http one: a parser leaves the host of an unknown scheme alone.
    ({ hostname } = new URL(`http://${written}`));
  } catch {
    return undefined;
  }
  const port = /:(\d+)$/.exec(authority);
  return {
    scheme: scheme.toLowerCase(),
    host: `${hostname}${port ? `:${port[1]}` : ''}`,
    hasCredentials: at !== -1,
    rest: end === -1 ? '' : afterSlashes.slice(end),
  };
}

/** Scheme and host as {@link cardUrl} shows them, whole, to compare. Undefined when the host is not known. */
export function dialledOrigin(url: string): string | undefined {
  const parts = urlParts(url);
  return parts && `${parts.scheme}${parts.host}`;
}

const NO_CREDENTIALS = '(credentials hidden)@';

function whole(url: string): string {
  const parts = urlParts(url);
  if (!parts) {
    return url.replace(
      /^(\s*(?:[a-z][a-z0-9+.-]*|\{\{[^{}]+\}\}):\/\/)?[^/\\?#]*@/i,
      `$1${NO_CREDENTIALS}`
    );
  }
  const { scheme, host, hasCredentials, rest } = parts;
  return `${scheme}${hasCredentials ? NO_CREDENTIALS : ''}${host}${rest}`;
}

/** A URL with the host that is really dialled. */
export function cardUrl(url: string): CardText {
  return line`${whole(url)}`;
}

/** The whole of a URL that {@link cardUrl} cuts short, for the end of a card. */
export function longUrl(url: string): CardText[] {
  const text = whole(url);
  const cut = text.length > MAX_VALUE_CHARS || visible(text).length > MAX_VALUE_CHARS;
  return cut ? block(line`URL`, text) : [];
}

/** Only the scheme and host of a URL. */
export function cardOrigin(url: string): CardText {
  const parts = urlParts(url);
  if (parts) return line`${parts.scheme}${parts.host}`;
  // `{{host}}/path`: up to the path, without credentials.
  const [, scheme = '', host = ''] =
    /^((?:[a-z][a-z0-9+.-]*|\{\{[^{}]+\}\}):\/\/)?(?:[^/\\?#]*@)?([^/\\?#]*)/i.exec(url.trim()) ??
    [];
  return line`${scheme}${host}`;
}
