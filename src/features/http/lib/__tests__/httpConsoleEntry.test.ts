import { describe, expect, it } from 'vitest';
import {
  diskEntryToHttpRequest,
  entryToCodeForm,
  entryToCodeRequest,
  entryToCurl,
  entryToHttpRequest,
} from '@/store/useConsoleStore';
import type { Response as ApiResponse, HttpRequest, RequestBody } from '@/types';
import { captureRequestBody, httpConsoleEntry } from '../httpConsoleEntry';

const response = {
  id: 'r',
  requestId: 'q',
  status: 200,
  statusText: 'OK',
  headers: {},
  body: '{}',
  size: 2,
  time: 5,
  timestamp: 1,
} as ApiResponse;

const request = (patch: Partial<HttpRequest>): HttpRequest => ({
  ...diskEntryToHttpRequest('POST', 'https://api.test/items'),
  ...patch,
});
const field = (key: string, value: string) => ({
  id: key,
  key,
  value,
  enabled: true,
  type: 'text' as const,
});
const entryFor = (body: RequestBody, patch: Partial<HttpRequest> = {}) => ({
  ...httpConsoleEntry({ request: request({ body, ...patch }), response }),
  id: 'e',
});

describe('captureRequestBody', () => {
  it('records a file part by name only', () => {
    const captured = captureRequestBody({
      type: 'form-data',
      formData: [
        field('note', 'hi'),
        {
          id: 'f',
          key: 'doc',
          value: '',
          enabled: true,
          type: 'file',
          file: new File(['secret bytes'], 'a.txt'),
        } as never,
      ],
    });
    expect(captured.formData).toContainEqual({ name: 'note', value: 'hi' });
    expect(JSON.stringify(captured)).not.toContain('secret bytes');
  });

  it('keeps variables as typed', () => {
    expect(captureRequestBody({ type: 'json', raw: '{"a":"{{token}}"}' }).text).toContain(
      '{{token}}'
    );
  });

  it('survives a GraphQL body that is not valid JSON', () => {
    expect(captureRequestBody({ type: 'graphql', raw: '{oops' }).text).toBeDefined();
  });

  it.each(['none', 'binary'] as const)('has no text for a %s body', (type) => {
    expect(captureRequestBody({ type }).text).toBeUndefined();
  });
});

describe('httpConsoleEntry', () => {
  it('records the query string from the parameter rows', () => {
    const entry = entryFor(
      { type: 'none' },
      { params: [{ id: '1', key: 'page', value: '2', enabled: true }] }
    );
    expect(entry.request.url).toBe('https://api.test/items?page=2');
  });

  it('shows the Content-Type and the host of the sent URL', () => {
    const { request: sent } = entryFor({ type: 'json', raw: '{"a":1}' });
    expect(sent.headers['Content-Type']).toBe('application/json');
    expect(sent.headers.Host).toBe('api.test');
  });

  it('keeps an urlencoded body through a draft and cURL', () => {
    const entry = entryFor({
      type: 'x-www-form-urlencoded',
      formData: [field('a', '1'), field('b', 'two words')],
    });
    expect(entryToCurl(entry)).toContain('a=1');
    const draft = entryToHttpRequest(entry);
    expect(draft?.body.type).toBe('x-www-form-urlencoded');
    expect(draft?.body.formData?.map((f) => f.value)).toEqual(['1', 'two words']);
  });

  it('keeps multipart fields through a draft and cURL', () => {
    const entry = entryFor({ type: 'form-data', formData: [field('note', '@hi')] });
    expect(entryToCurl(entry)).toContain("--form-string 'note=@hi'");
    expect(entryToHttpRequest(entry)?.body.formData?.[0]?.key).toBe('note');
  });

  it('leaves a template URL without a host', () => {
    const entry = entryFor({ type: 'none' }, { url: '{{base}}/x' });
    expect(entry.request.headers.Host).toBeUndefined();
  });

  it('hands code generators the body of a form send', () => {
    const urlencoded = entryFor({
      type: 'x-www-form-urlencoded',
      formData: [field('a', '1'), field('q', '{{term}}')],
    });
    expect(entryToCodeRequest(urlencoded)?.body.raw).toBe('a=1&q={{term}}');

    const multipart = entryFor({ type: 'form-data', formData: [field('note', 'hi')] });
    const form = entryToCodeForm(multipart);
    expect(form?.formData).toEqual([{ key: 'note', value: 'hi', type: 'text' }]);
    expect(form?.headers['Content-Type']).toBeUndefined();
  });

  it('records no body for a GraphQL GET: the URL carries the operation', () => {
    const entry = entryFor({ type: 'graphql', raw: '{ me }' }, { method: 'GET' });
    expect(entry.request.body).toBeUndefined();
    expect(entry.request.headers['Content-Type']).toBeUndefined();
  });

  it('keeps a typed Host in a draft and drops the one added for display', () => {
    const drafted = (evidence?: Record<string, string>) =>
      entryToHttpRequest({
        ...entryFor({ type: 'none' }),
        nativeDraft: {
          kind: 'http',
          credentialsOmitted: true,
          method: 'GET',
          url: 'https://api.test/x',
          headers: evidence ?? { Host: 'api.test' },
        },
      })?.headers;
    expect(drafted()).toEqual([]);
    expect(drafted({ Host: 'virtual.test' })?.[0]?.value).toBe('virtual.test');
  });

  it('leaves escapes in a raw body alone, malformed ones included', () => {
    const raw = '{"u":"%7B%7B50%-off%7D%7D"}';
    expect(entryFor({ type: 'json', raw }).request.body).toBe(raw);
  });

  it('reads form fields one at a time when it restores variables', () => {
    const formData = [field('a', '{{x'), field('b', 'y}}'), field('c', '{{ my var }}')];
    const text = entryFor({ type: 'x-www-form-urlencoded', formData }).request.body;
    expect(text).toBe('a=%7B%7Bx&b=y%7D%7D&c={{ my var }}');
  });
});

describe('bodies with nothing or something odd in them', () => {
  it('leaves the operation of a GraphQL GET to its URL', () => {
    expect(captureRequestBody({ type: 'graphql', raw: '{ me }' }, 'get')).toEqual({});
  });

  it('shows a GraphQL body as typed when its variables are not JSON', () => {
    const body = { type: 'graphql', raw: '{ me }', graphqlVariables: '{oops' } as const;
    expect(captureRequestBody(body).text).toBe('{ me }');
    expect(captureRequestBody({ type: 'graphql', graphqlVariables: '{oops' }).text).toBe('');
  });

  it('records empty bodies without text', () => {
    expect(captureRequestBody({ type: 'none' })).toEqual({});
    expect(captureRequestBody({ type: 'json', raw: '' }).text).toBeUndefined();
    expect(captureRequestBody({ type: 'form-data' }).formData ?? []).toEqual([]);
    expect(captureRequestBody({ type: 'text', raw: 'hi' })).toMatchObject({ text: 'hi' });
    const file = captureRequestBody({ type: 'binary' });
    expect(file.text).toBeUndefined();
  });

  it('adds no Host for a URL that has none, and keeps a typed one', () => {
    const hostFor = (url: string, headers: Record<string, string> = {}) =>
      httpConsoleEntry({ request: request({ url }), response, evidence: { url, headers } }).request
        .headers;
    expect(hostFor('{{base}}/x')).not.toHaveProperty('Host');
    expect(hostFor('file:///x')).not.toHaveProperty('Host');
    expect(hostFor('https://a.test/', { host: 'b.test' })).toEqual({ host: 'b.test' });
  });
});
