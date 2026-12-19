import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ArazzoRuntimeContext } from '../expression';
import {
  buildHttpRequest,
  parseResponseBody,
  resolvePayload,
  retryAfterSeconds,
  serializePayload,
  setJsonPointer,
} from '../http-request';
import type { ArazzoHttpTarget } from '../sources';

function ctx(inputs: Record<string, unknown> = {}): ArazzoRuntimeContext {
  return { inputs, outputs: {}, steps: {}, workflows: {}, sourceDescriptions: {} };
}

function target(extra: Partial<ArazzoHttpTarget> = {}): ArazzoHttpTarget {
  return {
    kind: 'http',
    source: 'api',
    method: 'POST',
    pathTemplate: '/items/{id}',
    serverUrl: 'https://api.test/v1/',
    declaredParameters: [],
    ...extra,
  };
}

describe('setJsonPointer', () => {
  it('replaces the whole document for the empty pointer', () => {
    expect(setJsonPointer({ a: 1 }, '', 'x')).toBe('x');
  });

  it('rejects a pointer that does not start with a slash', () => {
    expect(() => setJsonPointer({}, 'a', 1)).toThrow("'a' is not a JSON Pointer.");
  });

  it('sets a nested key on a clone and leaves the original untouched', () => {
    const original = { a: { b: 1 } };
    const result = setJsonPointer(original, '/a/b', 2);
    expect(result).toEqual({ a: { b: 2 } });
    expect(original).toEqual({ a: { b: 1 } });
  });

  it('decodes ~1 and ~0 escapes in tokens', () => {
    expect(setJsonPointer({ 'a/b': {} }, '/a~1b/c~0d', 1)).toEqual({ 'a/b': { 'c~d': 1 } });
  });

  it('walks array indices and replaces or appends array items', () => {
    expect(setJsonPointer({ list: [{ v: 1 }] }, '/list/0/v', 9)).toEqual({ list: [{ v: 9 }] });
    expect(setJsonPointer([1, 2], '/1', 5)).toEqual([1, 5]);
    expect(setJsonPointer([1], '/-', 2)).toEqual([1, 2]);
  });

  it('rejects a non-numeric token on an array leaf', () => {
    expect(() => setJsonPointer([1], '/x', 2)).toThrow('is not an array index');
  });

  it('rejects intermediate tokens that are missing', () => {
    expect(() => setJsonPointer({ a: {} }, '/missing/b', 1)).toThrow('does not exist');
    expect(() => setJsonPointer([[1]], '/x/0', 1)).toThrow('does not exist');
  });

  it('rejects a primitive parent, including a null root', () => {
    expect(() => setJsonPointer({ a: 5 }, '/a/b', 1)).toThrow('does not exist');
    expect(() => setJsonPointer(undefined, '/a', 1)).toThrow('does not exist');
  });

  it('refuses prototype-polluting keys', () => {
    for (const key of ['__proto__', 'constructor', 'prototype']) {
      expect(() => setJsonPointer({}, `/${key}`, 1)).toThrow('forbidden key');
    }
  });
});

describe('resolvePayload', () => {
  it('parses a JSON string payload before applying replacements', () => {
    const payload = resolvePayload(
      { payload: '{"a":1}', replacements: [{ target: '/a', value: '$inputs.v' }] },
      ctx({ v: 42 }),
      'application/json'
    );
    expect(payload).toEqual({ a: 42 });
  });

  it('keeps a string payload as text when the content type is not JSON', () => {
    expect(
      resolvePayload(
        { payload: 'hello', replacements: [{ target: '', value: 'bye' }] },
        ctx(),
        'text/plain'
      )
    ).toBe('bye');
  });

  it('accepts an explicit jsonpointer selector type, string or object form', () => {
    const body = {
      payload: { a: 1, b: 2 },
      replacements: [
        { target: '/a', value: 10, targetSelectorType: 'jsonpointer' },
        { target: '/b', value: 20, targetSelectorType: { type: 'jsonpointer', version: '1' } },
      ],
    };
    expect(resolvePayload(body, ctx(), 'application/json')).toEqual({ a: 10, b: 20 });
  });

  it('rejects unsupported selector types', () => {
    expect(() =>
      resolvePayload(
        {
          payload: {},
          replacements: [{ target: '$.a', value: 1, targetSelectorType: 'jsonpath' }],
        },
        ctx(),
        'application/json'
      )
    ).toThrow("Replacement target type 'jsonpath' is not supported.");
  });

  it('ignores a replacements value that is not an array', () => {
    expect(
      resolvePayload(
        { payload: { a: '$inputs.x' }, replacements: 'nope' as never },
        ctx({ x: 1 }),
        'application/json'
      )
    ).toEqual({ a: 1 });
  });
});

describe('serializePayload', () => {
  it('passes strings through', () => {
    expect(serializePayload('raw', 'application/json')).toBe('raw');
  });

  it('encodes form payloads and skips undefined fields', () => {
    expect(
      serializePayload(
        { a: 'x y', n: 1, o: { k: true }, skip: undefined },
        'application/x-www-form-urlencoded; charset=utf-8'
      )
    ).toBe('a=x+y&n=1&o=%7B%22k%22%3Atrue%7D');
  });

  it('falls back to JSON for non-record form payloads and for other types', () => {
    expect(serializePayload([1], 'application/x-www-form-urlencoded')).toBe('[1]');
    expect(serializePayload({ a: 1 }, 'application/json')).toBe('{"a":1}');
    expect(serializePayload(undefined, 'application/json')).toBe('null');
  });
});

describe('buildHttpRequest', () => {
  it('rejects a target without an absolute server URL', () => {
    expect(() =>
      buildHttpRequest(target({ serverUrl: '/relative' }), [], undefined, ctx())
    ).toThrow("Source 'api' declares no absolute server URL");
  });

  it('places path, query, header and cookie parameters and skips undefined values', () => {
    const built = buildHttpRequest(
      target(),
      [
        { name: 'id', in: 'path', value: 'a b' },
        { name: 'tag', in: 'query', value: ['x', 'y'] },
        { name: 'page', in: 'query', value: 2 },
        { name: 'X-Trace', in: 'header', value: 't-1' },
        { name: 'session', in: 'cookie', value: 'a;b' },
        { name: 'theme', in: 'cookie', value: 'dark' },
        { name: 'absent', in: 'query', value: '$inputs.missing' },
      ],
      undefined,
      ctx()
    );
    expect(built.method).toBe('POST');
    expect(built.url).toBe('https://api.test/v1/items/a%20b?tag=x&tag=y&page=2');
    expect(built.headers).toEqual({ 'X-Trace': 't-1', Cookie: 'session=a%3Bb; theme=dark' });
    expect(built.body).toBeUndefined();
    expect(built.exchange).toEqual({
      headers: built.headers,
      query: { tag: '["x","y"]', page: '2' },
      path: { id: 'a b' },
    });
    expect('body' in built.exchange).toBe(false);
  });

  it('rejects a parameter with an unknown location', () => {
    expect(() =>
      buildHttpRequest(target(), [{ name: 'q', in: 'querystring', value: 1 }], undefined, ctx())
    ).toThrow("Parameter 'q' needs in: path, query, header or cookie.");
  });

  it('rejects a path template variable that has no value', () => {
    expect(() => buildHttpRequest(target(), [], undefined, ctx())).toThrow(
      "Path parameter 'id' has no value."
    );
  });

  const noPath = () => target({ pathTemplate: '/items' });

  it('uses the request body content type and keeps an explicit Content-Type header', () => {
    const built = buildHttpRequest(
      noPath(),
      [{ name: 'content-type', in: 'header', value: 'application/vnd+json' }],
      { contentType: 'application/x-www-form-urlencoded', payload: { a: 1 } },
      ctx()
    );
    expect(built.body).toBe('a=1');
    expect(built.headers).toEqual({ 'content-type': 'application/vnd+json' });
    expect(built.exchange.body).toEqual({ a: 1 });
  });

  it('falls back to the target default content type', () => {
    const built = buildHttpRequest(
      target({ pathTemplate: '/items', defaultContentType: 'application/merge-patch+json' }),
      [],
      { payload: { a: 1 } },
      ctx()
    );
    expect(built.headers['Content-Type']).toBe('application/merge-patch+json');
    expect(built.body).toBe('{"a":1}');
  });

  it('infers text/plain for string payloads and application/json otherwise', () => {
    const text = buildHttpRequest(noPath(), [], { payload: 'hi' }, ctx());
    expect(text.headers['Content-Type']).toBe('text/plain');
    expect(text.body).toBe('hi');
    const structured = buildHttpRequest(
      noPath(),
      [],
      { payload: { n: '$inputs.n' } },
      ctx({ n: 3 })
    );
    expect(structured.headers['Content-Type']).toBe('application/json');
    expect(structured.body).toBe('{"n":3}');
  });

  it('sends no body when the request body has no payload', () => {
    const built = buildHttpRequest(noPath(), [], { contentType: 'application/json' }, ctx());
    expect(built.body).toBeUndefined();
    expect(built.headers).toEqual({});
  });
});

describe('parseResponseBody', () => {
  it('parses JSON bodies regardless of header case', () => {
    expect(parseResponseBody('{"a":1}', { 'Content-Type': 'application/json' })).toEqual({ a: 1 });
    expect(parseResponseBody('[1]', { 'content-type': 'application/problem+json' })).toEqual([1]);
  });

  it('returns the text for malformed JSON, blank JSON and non-JSON types', () => {
    expect(parseResponseBody('{oops', { 'content-type': 'application/json' })).toBe('{oops');
    expect(parseResponseBody('  ', { 'content-type': 'application/json' })).toBe('  ');
    expect(parseResponseBody('{"a":1}', { 'content-type': 'text/plain' })).toBe('{"a":1}');
    expect(parseResponseBody('{"a":1}', {})).toBe('{"a":1}');
  });
});

describe('retryAfterSeconds', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('returns undefined without headers or without the header', () => {
    expect(retryAfterSeconds(undefined)).toBeUndefined();
    expect(retryAfterSeconds({ other: '1' })).toBeUndefined();
  });

  it('reads delta-seconds case-insensitively', () => {
    expect(retryAfterSeconds({ 'RETRY-AFTER': ' 12 ' })).toBe(12);
  });

  it('reads an HTTP date relative to now and clamps past dates to zero', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2030-01-01T00:00:00Z'));
    expect(retryAfterSeconds({ 'retry-after': 'Tue, 01 Jan 2030 00:00:30 GMT' })).toBe(30);
    expect(retryAfterSeconds({ 'retry-after': 'Mon, 31 Dec 2029 00:00:00 GMT' })).toBe(0);
  });

  it('returns undefined for an unparseable value', () => {
    expect(retryAfterSeconds({ 'retry-after': 'soon' })).toBeUndefined();
  });
});
