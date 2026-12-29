/** Agent-written text on a card stays inside the line it belongs to (pure). */

import { describe, expect, it } from 'vitest';
import {
  block,
  cardOrigin,
  cardUrl,
  group,
  line,
  longUrl,
  MAX_BLOCK_CHARS,
  MAX_NAME_CHARS,
  MAX_VALUE_CHARS,
  row,
} from '../cardText';

const name = (text: string) => line`Folder “${text}”`.text;

describe('line', () => {
  it.each([
    ['a line break', 'a\nNo scripts', 'a\\u{a}No scripts'],
    ['a carriage return', 'a\rb', 'a\\u{d}b'],
    ['a line separator', 'a\u2028b', 'a\\u{2028}b'],
    ['a direction override', 'a\u202eb', 'a\\u{202e}b'],
    ['a zero-width space', 'a\u200bb', 'a\\u{200b}b'],
    ['a no-break space', 'a\u00a0b', 'a\\u{a0}b'],
    ['a blank Hangul letter', 'a\u3164b', 'a\\u{3164}b'],
    ['a blank Braille cell', 'a\u2800b', 'a\\u{2800}b'],
    ['a long run of one of them', `a${'\u200b'.repeat(90)}b`, 'a\\u{200b}×90b'],
    ['a wide gap', `a${' '.repeat(90)}b`, 'a(90 spaces)b'],
    ['a closing quote', 'a” (safe) “b', 'a\\u{201d} (safe) \\u{201c}b'],
  ])('spells out %s in a name', (_, written, shown) => {
    expect(name(written)).toBe(`Folder “${shown}”`);
  });

  it.each(['Ünïted 名前 (v2)', 'Ship it 🚀', '⚠️ prod', '👩‍💻 team', 'नमस्ते दुनिया'])(
    'leaves an ordinary name alone: %s',
    (written) => {
      expect(name(written)).toBe(`Folder “${written}”`);
    }
  );

  it('keeps right-to-left names from swapping places', () => {
    expect(line`Rename “${'שלום'}” → “${'עולם'}”`.text).toBe(
      'Rename “\u2068שלום\u2069” → “\u2068עולם\u2069”'
    );
  });

  it('spells out marks that would paint over other lines', () => {
    expect(name(`a${'\u0336'.repeat(6)}`)).toBe(`Folder “a${'\u0336'.repeat(4)}\\u{336}\\u{336}”`);
  });

  it('cuts a long name or value and says how much is missing', () => {
    expect(name('n'.repeat(MAX_NAME_CHARS + 5))).toBe(
      `Folder “${'n'.repeat(MAX_NAME_CHARS)}… (${MAX_NAME_CHARS + 5} characters in total)”`
    );
    expect(line`Value: ${'v'.repeat(MAX_VALUE_CHARS + 7)}`.text).toBe(
      `Value: ${'v'.repeat(MAX_VALUE_CHARS)}… (${MAX_VALUE_CHARS + 7} characters in total)`
    );
  });
});

describe('block and group', () => {
  it('keeps line breaks and indents every line below the label', () => {
    const [text] = block(line`Test script`, 'a();\r\nNo scripts\n\tb();');
    expect(text?.text).toBe('Test script, 22 characters:\n  a();\n  No scripts\n  \tb();');
    const [rows] = group(line`Headers`, [
      row('X\nA', 'b\nc', [line`Content-Type: ${'t\nu'}`]),
      row('Token', null),
    ]);
    expect(rows?.text).toBe(
      'Headers:\n  X\\u{a}A: b\\u{a}c\n    Content-Type: t\\u{a}u\n  Token: (value hidden)'
    );
    expect(group(line`Headers`, [])).toEqual([]);
  });

  it('counts blank lines that would hide what follows', () => {
    const [text] = block(line`Test script`, `a();${'\n \n'.repeat(200)}b();`);
    expect(text?.text).toMatch(/:\n {2}a\(\);\n {2}\(\d+ blank lines\)\n {2}b\(\);$/);
  });

  it('spells out direction characters in code', () => {
    const [text] = block(line`Test script`, 'if (ok /*\u2066 */) {}');
    expect(text?.text).toContain('/*\\u{2066} */');
  });

  it('is quick on a body made to be slow', () => {
    const started = performance.now();
    for (const slow of [' ', '\t', ' \t', '\n', '\n ', '\u0301', '\u200b\u200c']) {
      block(line`Body`, slow.repeat(MAX_BLOCK_CHARS));
      for (let i = 0; i < 100; i++) line`Value: ${slow.repeat(100_000)}`;
    }
    expect(performance.now() - started).toBeLessThan(1_000);
  });
});

describe('URLs', () => {
  it.each([
    ['https://evil.test\\@api.test/x', 'https://evil.test'],
    ['https:///evil.test/x', 'https://evil.test'],
    ['https://api.test@evil.test/x', 'https://evil.test'],
    ['https://a@b@evil.test:8443', 'https://evil.test:8443'],
    ['https://evil.test#@api.test/', 'https://evil.test'],
    ['https://EVIL。test/', 'https://evil.test'],
    ['https://\u0430pi.test/', 'https://xn--pi-6kc.test'],
    ['http://2130706433/', 'http://127.0.0.1'],
    ['http://[::1]:3000/x', 'http://[::1]:3000'],
    ['grpcs://\u0430pi.test:443', 'grpcs://xn--pi-6kc.test:443'],
    ['grpc.test:443', 'grpc.test:443'],
    ['https://user:pw@{{host}}/x', 'https://{{host}}'],
    ['https://{{user}}:{{pw}}@\u0430pi.test/x', 'https://xn--pi-6kc.test'],
    ['{{baseUrl}}/x', '{{baseUrl}}'],
  ])('names the host dialled for %s', (url, origin) => {
    expect(cardOrigin(url).text).toBe(origin);
  });

  it('agrees with the URL parser of the send', () => {
    const pieces = ['evil.test', 'api.test', '@', '\\', ':', '/', '?', '#', '%2e', '\t', 'a:b'];
    let checked = 0;
    for (const a of pieces)
      for (const b of pieces)
        for (const c of pieces)
          for (const d of pieces) {
            const url = `https://${a}${b}${c}${d}`;
            if (!URL.canParse(url)) continue;
            checked++;
            expect(new URL(cardOrigin(url).text).host, url).toBe(new URL(url).host);
          }
    expect(checked).toBeGreaterThan(1_000);
  });

  it('hides credentials and keeps the path as written', () => {
    expect(cardUrl('https://user:pw@api.test/a?b=%20c').text).toBe(
      'https://(credentials hidden)@api.test/a?b=%20c'
    );
    expect(cardUrl('https://user:pw@{{host}}/a@b').text).toBe(
      'https://(credentials hidden)@{{host}}/a@b'
    );
    expect(longUrl('https://api.test/')).toEqual([]);
  });
});

it('never shows a login behind a scheme that is a variable', () => {
  const url = '{{proto}}://me:pw@api.test/a';
  expect(cardUrl(url).text).toBe('{{proto}}://(credentials hidden)@api.test/a');
  expect(cardOrigin(url).text).toBe('{{proto}}://api.test');
});
