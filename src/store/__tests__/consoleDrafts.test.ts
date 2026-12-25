import { describe, expect, it } from 'vitest';
import {
  entryToCodeForm,
  entryToCodeRequest,
  entryToCurl,
  entryToGraphqlRequest,
  entryToGrpcRequest,
  entryToHttpRequest,
} from '../consoleDrafts';
import type { ConsoleEntry } from '../useConsoleStore';

const URL_ = 'https://api.test/x';

const captured = (request: Record<string, unknown>, draft: Record<string, unknown> = {}) => {
  const base = { method: 'POST', url: URL_, headers: {}, body: undefined, ...request };
  return {
    id: 'e',
    timestamp: 1,
    protocol: 'http',
    request: base,
    response: { status: 200, statusText: 'OK', headers: {}, body: '', size: 0, time: 1 },
    nativeDraft: {
      kind: 'http',
      method: base.method,
      url: base.url,
      headers: base.headers,
      body: base.body,
      ...draft,
    },
  } as unknown as ConsoleEntry;
};

describe('HTTP draft body', () => {
  it('keeps form fields as rows, with masked ones and files switched off', () => {
    const formData = [
      { name: 'note', value: 'hello' },
      { name: 'password', value: '[REDACTED]' },
      { name: 'doc', value: '', fileName: 'a.pdf' },
    ];
    const draft = entryToHttpRequest(captured({ bodyType: 'form-data', formData }));
    expect(draft?.body).toMatchObject({
      type: 'form-data',
      formData: [
        { key: 'note', value: 'hello', enabled: true, type: 'text' },
        { key: 'password', enabled: false },
        { key: 'doc', value: '', enabled: false, type: 'file' },
      ],
    });
  });

  it('splits a URL-encoded body into rows', () => {
    const encoded = { bodyType: 'x-www-form-urlencoded', body: 'a=1&b=two+words' };
    expect(entryToHttpRequest(captured(encoded))?.body).toMatchObject({
      formData: [
        { key: 'a', value: '1' },
        { key: 'b', value: 'two words' },
      ],
    });
    const empty = { bodyType: 'x-www-form-urlencoded' };
    expect(entryToHttpRequest(captured(empty))?.body).toMatchObject({ formData: [] });
  });

  it('keeps the captured type, and guesses only when there is none', () => {
    const body = (request: Record<string, unknown>) => entryToHttpRequest(captured(request))?.body;
    expect(body({ bodyType: 'binary' })).toEqual({ type: 'binary' });
    expect(body({ bodyType: 'xml', body: '<a/>' })).toEqual({ type: 'xml', raw: '<a/>' });
    expect(body({ bodyType: 'text', body: '{}' })).toEqual({ type: 'text', raw: '{}' });
    expect(body({ body: ' [1]' })).toEqual({ type: 'json', raw: ' [1]' });
    expect(body({ body: 'plain' })).toEqual({ type: 'text', raw: 'plain' });
    expect(body({ body: '' })).toEqual({ type: 'none' });
    expect(body({})).toEqual({ type: 'none' });
  });
});

it('leaves out a Host header that only repeats the URL', () => {
  const headers = (url: string, host: string) =>
    entryToHttpRequest(captured({ url, headers: { Host: host } }))?.headers.length;
  expect(headers(URL_, 'api.test')).toBe(0);
  expect(headers(URL_, 'other.test')).toBe(1);
  expect(headers('{{base}}/x', 'api.test')).toBe(1);
});

it('gives each protocol its own draft only', () => {
  const http = captured({});
  expect(entryToGraphqlRequest(http)).toBeNull();
  expect(entryToGrpcRequest(http)).toBeNull();
  expect(entryToHttpRequest(captured({}, { kind: 'grpc' }))).toBeNull();
});

describe('code request', () => {
  it('prints a URL-encoded body as it was sent', () => {
    const encoded = { bodyType: 'x-www-form-urlencoded', body: 'a=1' };
    expect(entryToCodeRequest(captured(encoded))?.body).toMatchObject({ raw: 'a=1' });
    expect(entryToCodeRequest(captured({ bodyType: 'x-www-form-urlencoded' }))?.body).toMatchObject(
      { raw: '' }
    );
  });

  it('prints a GraphQL GET without a body and a POST with its envelope', () => {
    const graphql = { kind: 'graphql', query: '{ me }', variables: '' };
    const get = captured({ method: 'GET' }, graphql);
    expect(entryToCodeRequest(get)).toMatchObject({ method: 'GET', body: { type: 'none' } });
    expect(entryToGraphqlRequest(get)?.method).toBe('GET');
    expect(entryToCodeRequest(captured({ body: '{"query":"{ me }"}' }, graphql))).toMatchObject({
      method: 'POST',
      body: { type: 'json', raw: '{"query":"{ me }"}' },
    });
  });

  it('hands multipart fields over without the captured Content-Type', () => {
    expect(entryToCodeForm(captured({}))).toBeUndefined();
    expect(entryToCodeForm(captured({ bodyType: 'form-data' }))?.formData).toEqual([]);
    const form = captured({
      bodyType: 'form-data',
      headers: { 'Content-Type': 'multipart/form-data', 'X-A': '1' },
      formData: [
        { name: 'note', value: 'hello' },
        { name: 'doc', value: '', fileName: 'a.pdf' },
      ],
    });
    expect(entryToCodeForm(form)).toEqual({
      headers: { 'X-A': '1' },
      formData: [
        { key: 'note', value: 'hello', type: 'text' },
        { key: 'doc', value: 'a.pdf', type: 'file' },
      ],
    });
  });
});

describe('cURL', () => {
  it('writes multipart fields and leaves the boundary to curl', () => {
    const command = entryToCurl(
      captured({
        bodyType: 'form-data',
        headers: { 'Content-Type': 'multipart/form-data', 'X-A': '1' },
        formData: [
          { name: 'note', value: '@literal' },
          { name: 'doc', value: '', fileName: 'a "b".pdf' },
        ],
      })
    );
    expect(command).toContain("--form-string 'note=@literal'");
    expect(command).toContain('-F \'doc=@"a \\"b\\".pdf"\'');
    expect(command).toContain("-H 'X-A: 1'");
    expect(command).not.toContain('Content-Type');
  });

  it('names a placeholder file for a binary body', () => {
    expect(entryToCurl(captured({ bodyType: 'binary' }))).toContain('--data-binary @file');
  });

  it('keeps braces in the URL and an empty header as they were sent', () => {
    const command = entryToCurl(captured({ url: '{{base}}/x', headers: { 'X-Empty': '' } }));
    expect(command).toContain("--globoff '{{base}}/x'");
    expect(command).toContain("-H 'X-Empty;'");
    expect(entryToCurl(captured({}))).not.toContain('--globoff');
  });
});
