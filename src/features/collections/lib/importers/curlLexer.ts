/** Splits a pasted POSIX-shell cURL command into its words, as the shell would. */

const ANSI_C_SIMPLE_ESCAPES: Readonly<Record<string, string>> = {
  n: '\n',
  t: '\t',
  r: '\r',
  '\\': '\\',
  "'": "'",
  '"': '"',
};

/**
 * Decode one bash ANSI-C (`$'…'`) escape whose backslash sits at `start`.
 * Returns the decoded text and the index of the escape's last character.
 * Unknown escapes are kept verbatim (backslash included), as bash does.
 */
function decodeAnsiCEscape(source: string, start: number): { text: string; end: number } {
  const kind = source[start + 1] ?? '';
  const simple = ANSI_C_SIMPLE_ESCAPES[kind];
  if (simple !== undefined) return { text: simple, end: start + 1 };
  const width = kind === 'x' ? 2 : kind === 'u' ? 4 : 0;
  if (width > 0) {
    const digits = /^[0-9a-fA-F]+/.exec(source.slice(start + 2, start + 2 + width))?.[0];
    if (digits) {
      return {
        text: String.fromCodePoint(Number.parseInt(digits, 16)),
        end: start + 1 + digits.length,
      };
    }
  }
  return { text: `\\${kind}`, end: start + 1 };
}

export function lexPosix(source: string): string[] {
  const tokens: string[] = [];
  let current = '';
  // `ansi` is bash's `$'…'` quoting (Chrome DevTools "Copy as cURL" emits it).
  let quote: "'" | '"' | 'ansi' | undefined;
  // A quoted-but-empty word (`-d ''`) is still an argument; without this flag
  // it would vanish and the next word (the URL) would become the option value.
  let quoted = false;
  const push = () => {
    if (current || quoted) tokens.push(current);
    current = '';
    quoted = false;
  };
  for (let i = 0; i < source.length; i++) {
    const char = source.charAt(i);
    if (quote === 'ansi') {
      if (char === "'") {
        quote = undefined;
      } else if (char === '\\' && i + 1 < source.length) {
        const decoded = decodeAnsiCEscape(source, i);
        current += decoded.text;
        i = decoded.end;
      } else {
        current += char;
      }
      continue;
    }
    if (quote) {
      if (char === quote) {
        quote = undefined;
        continue;
      }
      if (quote === '"' && char === '\\' && i + 1 < source.length) {
        // A backslash-newline inside double quotes is a line continuation.
        if (source[i + 1] === '\n') i++;
        else if (source[i + 1] === '\r' && source[i + 2] === '\n') i += 2;
        else if ('$`"\\'.includes(source.charAt(i + 1))) current += source.charAt(++i);
        // Any other backslash is literal inside double quotes.
        else current += char;
      } else current += char;
      continue;
    }
    if (char === '$' && source[i + 1] === "'") {
      quote = 'ansi';
      quoted = true;
      i++;
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      quoted = true;
      continue;
    }
    if (char === '`')
      throw new Error('PowerShell/cmd syntax is not supported; paste POSIX shell cURL syntax.');
    // Windows cmd "Copy as cURL": ` ^` line continuations and `^"` quote escapes.
    if (char === '^' && (current === '' || /\s/.test(source.charAt(i - 1)))) {
      const next = source.charAt(i + 1);
      if (next === '' || next === '"' || /\s/.test(next)) {
        throw new Error('PowerShell/cmd syntax is not supported; paste POSIX shell cURL syntax.');
      }
    }
    if (char === '\\') {
      // Line continuation, LF or Windows CRLF.
      if (source[i + 1] === '\n') {
        i++;
        continue;
      }
      if (source[i + 1] === '\r' && source[i + 2] === '\n') {
        i += 2;
        continue;
      }
      if (i + 1 < source.length) current += source.charAt(++i);
      continue;
    }
    if (/\s/.test(char)) {
      push();
      continue;
    }
    if (char === ';' || char === '|' || char === '&') {
      // Only an unquoted operator chains commands: `-d '&'` is data.
      throw new Error(
        'Only one cURL command may be imported; shell command chaining is not supported.'
      );
    }
    current += char;
  }
  if (quote) throw new Error('Unterminated POSIX shell quote in cURL command.');
  push();
  return tokens;
}
