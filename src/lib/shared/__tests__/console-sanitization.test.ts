import { describe, expect, it } from 'vitest';
import {
  sanitizeConsoleEntry,
  sanitizeConsoleHeaders,
  sanitizeConsoleText,
  sanitizeConsoleUrl,
} from '../console-sanitization';

const response = {
  id: 'response',
  requestId: 'request',
  status: 200,
  statusText: 'OK',
  headers: {},
  body: '',
  size: 0,
  time: 1,
  timestamp: 1,
};

describe('console sanitization edge cases', () => {
  it('redacts URL userinfo and credential query parameters in malformed templates', () => {
    expect(sanitizeConsoleUrl('https://user:password@api.example.test/users')).toContain(
      '%5BREDACTED%5D:%5BREDACTED%5D@'
    );
    expect(sanitizeConsoleUrl('{{baseUrl}}/users?token=plaintext-secret&page=2')).toBe(
      '{{baseUrl}}/users?token=[REDACTED]&page=2'
    );
  });

  it('keeps arrays for safe headers while redacting credential headers', () => {
    expect(
      sanitizeConsoleHeaders({ Accept: ['application/json'], Cookie: ['session=plaintext'] })
    ).toEqual({
      Accept: ['application/json'],
      Cookie: ['[REDACTED]'],
    });
  });

  it('redacts every setCookies value but keeps names + known attributes for the Cookies view (#855)', () => {
    const entry = sanitizeConsoleEntry({
      timestamp: 1,
      protocol: 'http',
      request: { method: 'GET', url: 'https://api.example.test', headers: {} },
      response: {
        ...response,
        headers: { 'set-cookie': 'pref=dark' },
        setCookies: [
          'session=plaintext-secret; Path=/; HttpOnly; Secure; SameSite=Lax',
          'csrf=tok; Expires=Wed, 21 Oct 2037 07:28:00 GMT; Max-Age=60; Domain=example.test',
          'pref=dark; X-Custom=leaky-secret; Partitioned',
          'no-pair-secret',
        ],
      },
    });
    expect(entry.response.headers['set-cookie']).toBe('[REDACTED]');
    expect(entry.response.setCookies).toEqual([
      'session=[REDACTED]; Path=/; HttpOnly; Secure; SameSite=Lax',
      'csrf=[REDACTED]; Expires=Wed, 21 Oct 2037 07:28:00 GMT; Max-Age=60; Domain=example.test',
      'pref=[REDACTED]; Partitioned',
      '[REDACTED]',
    ]);
    const json = JSON.stringify(entry);
    for (const secret of ['plaintext-secret', '=tok', 'dark', 'leaky-secret', 'no-pair-secret']) {
      expect(json).not.toContain(secret);
    }
  });

  it('preserves optional native-draft fields after sanitization', () => {
    const http = sanitizeConsoleEntry({
      timestamp: 1,
      protocol: 'http',
      request: { method: 'GET', url: 'https://api.example.test', headers: {} },
      response,
      nativeDraft: {
        kind: 'http',
        credentialsOmitted: true,
        method: 'GET',
        url: 'https://api.example.test',
        headers: {},
        body: '',
      },
    });
    const graphql = sanitizeConsoleEntry({
      timestamp: 1,
      protocol: 'graphql',
      request: { method: 'POST', url: 'https://api.example.test/graphql', headers: {} },
      response,
      nativeDraft: {
        kind: 'graphql',
        credentialsOmitted: true,
        url: 'https://api.example.test/graphql',
        headers: {},
        query: 'query Viewer { viewer { id } }',
        variables: '{}',
        operationName: 'Viewer',
      },
    });

    expect(http.nativeDraft).toMatchObject({ body: '' });
    expect(graphql.nativeDraft).toMatchObject({ operationName: 'Viewer' });
  });
});

describe('text that is almost JSON', () => {
  it('redacts secret-named fields when a {{variable}} keeps it from parsing', () => {
    const text = '{"password":"hun\\"ter2", "token": {{t}}, "limit": {{limit}}}';
    expect(sanitizeConsoleText(text)).toBe(
      '{"password":"[REDACTED]", "token": "[REDACTED]", "limit": {{limit}}}'
    );
  });

  it('redacts a value cut off by the size limit', () => {
    expect(sanitizeConsoleText('{"password":"hunter2')).not.toContain('hunter2');
  });

  it('redacts a whole object or array under a secret name', () => {
    const text =
      '{"credentials":{"user":"bob","n":{{n}},"s":"a}b"},"secrets":["x",["y"]],"limit":{{limit}}}';
    expect(sanitizeConsoleText(text)).toBe(
      '{"credentials":"[REDACTED]","secrets":"[REDACTED]","limit":{{limit}}}'
    );
  });

  it('redacts a value cut off right after a backslash', () => {
    expect(sanitizeConsoleText('{"password":"hunter2\\')).toBe('{"password":"[REDACTED]"');
  });

  it('copes with a very long value', () => {
    const long = 'A'.repeat(12_000_000);
    const text = `{"file":"${long}","password":"${long}","id":{{id}}}`;
    expect(sanitizeConsoleText(text).length).toBeLessThan(long.length + 100);
  });
});

describe('secret values that are not plain strings', () => {
  it.each([
    ['an object', '{"token":{"a":[1,"}"]},"ok":1}', '{"token":"[REDACTED]","ok":1}'],
    ['an array', '{"token":["a","b"],"ok":1}', '{"token":"[REDACTED]","ok":1}'],
    ['a number', '{"token":123,"ok":1}', '{"token":"[REDACTED]","ok":1}'],
    ['the last field', '{"ok":1,"token":123}', '{"ok":1,"token":"[REDACTED]"}'],
  ])('masks %s', (_name, text, masked) => {
    expect(JSON.parse(sanitizeConsoleText(text))).toEqual(JSON.parse(masked));
  });

  it('masks them in text that is only nearly JSON', () => {
    const cut = (value: string) => sanitizeConsoleText(`{"token":${value},"ok":1,`);
    for (const value of ['{"a":["hidden","}"]}', '["hidden"]', '"hidden"']) {
      expect(cut(value)).not.toContain('hidden');
      expect(cut(value)).toContain('"ok":1');
    }
    expect(sanitizeConsoleText('{"token":"hidden')).not.toContain('hidden');
  });
});

it.each([
  ['a stray quote in a value', '{"size": 5", "password": "hunter2"}'],
  ['an unescaped quote', '{"note": "5" tall", "password": "hunter2"}'],
  ['a quote in a comment', '{ // 5" wide\n "password": "hunter2"}'],
  ['a missing closing quote', '{"note": "abc,\n "password": "hunter2"}'],
  ['a quote inside the secret', '{"password": "a"hunter2", "limit": {{n}}}'],
  ['a quote and a space inside the secret', '{"password": "a" hunter2", "limit": {{n}}}'],
  ['an escaped quote', '{"path": "C:\\", "password": "hunter2", "limit": {{n}}}'],
  ['a stray backslash', '{"a": 1 \\"password": "hunter2"}'],
  ['a lone quote at the end', '{"password": "hunter2"} "'],
])('masks a secret after %s', (_name, text) => {
  expect(sanitizeConsoleText(text)).not.toContain('hunter2');
});

it('masks credentials in form bodies by field name', () => {
  const request = { method: 'POST', url: 'https://a.test/', headers: {} };
  const sanitized = (patch: object) =>
    sanitizeConsoleEntry({ timestamp: 1, request: { ...request, ...patch }, response } as never)
      .request;
  expect(
    sanitized({ bodyType: 'x-www-form-urlencoded', body: 'flag&password=hidden&note=hi' }).body
  ).toMatch(/^flag&password=(?!hidden).*&note=hi$/);
  expect(
    sanitized({
      bodyType: 'form-data',
      formData: [
        { name: 'password', value: 'hidden' },
        { name: 'note', value: 'hi' },
      ],
    }).formData
  ).toEqual([
    { name: 'password', value: '[REDACTED]' },
    { name: 'note', value: 'hi' },
  ]);
});

it.each([
  ['spaces before the separator', '{"token": "hidden" \t, "limit": {{n}}}', '"limit": {{n}}'],
  ['a line break instead of a comma', '{"token": "hidden"\n "limit": 1,', '"limit": 1'],
  ['a cut-off object', '{"token": {"a": ["hidden"', ''],
  ['a bare word for a value', '{"token": hidden "limit": {{n}}}', '"limit": {{n}}'],
  ['nothing before the closing brace', '{"limit": {{n}}, "token":}', '"limit": {{n}}'],
  ['no value at all', '{"token":, "limit": {{n}}}', '"limit": {{n}}'],
  ['a nested object', '{"token": {"a": {"b": "hidden"}}, "limit": {{n}}}', '"limit": {{n}}'],
])('keeps what follows a secret with %s', (_name, text, kept) => {
  expect(sanitizeConsoleText(text)).not.toContain('hidden');
  expect(sanitizeConsoleText(text)).toContain(kept);
});

describe('numbers in a JSON body', () => {
  it('stay as they were sent', () => {
    const body = '{"id":12345678901234567890,"price":1.0,"e":1e3,"list":[0.10],"password":"x"}';
    expect(sanitizeConsoleText(body)).toBe(body.replace('"x"', '"[REDACTED]"'));
  });
});
