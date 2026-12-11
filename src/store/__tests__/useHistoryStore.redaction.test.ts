import { beforeEach, describe, expect, it } from 'vitest';
import type { Collection, Request, Response } from '@/types';
import { useCollectionStore } from '../useCollectionStore';
import { useEnvironmentStore } from '../useEnvironmentStore';
import { scrubHistoryItem, toHistoryResolvedUrl, useHistoryStore } from '../useHistoryStore';

const httpRequest = {
  id: 'r1',
  type: 'http',
  name: 'r',
  method: 'GET',
  url: 'https://user:pw@api.test/x?api_key=abc&q=1',
  headers: [
    { id: 'h1', key: 'Authorization', value: 'Bearer secret', enabled: true },
    { id: 'h2', key: 'Accept', value: 'application/json', enabled: true },
  ],
  params: [],
  body: { type: 'none' },
  auth: { type: 'none' },
} as unknown as Request;

const response = {
  id: 'resp',
  requestId: 'r1',
  status: 200,
  statusText: 'OK',
  headers: { 'Set-Cookie': 'sid=1', 'Content-Type': 'text/plain' },
  setCookies: ['sid=1'],
  body: '',
  size: 0,
  time: 1,
} as unknown as Response;

describe('history redaction (#924)', () => {
  beforeEach(() => useHistoryStore.getState().clearHistory());

  it('blanks inline credentials, resolved URL secrets and Set-Cookie', () => {
    useHistoryStore
      .getState()
      .addHistoryItem(httpRequest, response, 'https://user:pw@api.test/x?api_key=abc&q=1');
    const item = useHistoryStore.getState().history[0];
    if (item?.request.type !== 'http') throw new Error('missing history item');
    expect(item.request.headers.find((h) => h.key === 'Authorization')?.value).toBe('');
    expect(item.request.headers.find((h) => h.key === 'Accept')?.value).toBe('application/json');
    expect(item.request.url).not.toContain('pw@');
    expect(item.request.url).not.toContain('abc');
    expect(item.resolvedUrl).not.toContain('pw@');
    expect(item.resolvedUrl).not.toContain('abc');
    expect(item.response?.headers['Set-Cookie']).toBe('');
    expect(item.response?.headers['Content-Type']).toBe('text/plain');
    expect(item.response?.setCookies).toEqual(['sid=[REDACTED]']);
  });
});

describe('history redaction: re-send, resolved secrets, grpc metadata (#924)', () => {
  beforeEach(() => {
    useHistoryStore.getState().clearHistory();
    useEnvironmentStore.setState({ environments: [], activeEnvironmentId: null });
  });

  it('keeps {{var}} credential templates so re-send re-resolves from the environment', () => {
    const request = {
      ...httpRequest,
      url: 'https://api.test/x?api_key={{apiKey}}',
      headers: [
        { id: 'h1', key: 'Authorization', value: 'Bearer {{token}}', enabled: true },
        { id: 'h2', key: 'X-Api-Key', value: 'literal-secret-value', enabled: true },
      ],
    } as unknown as Request;
    useHistoryStore.getState().addHistoryItem(request, undefined, 'https://api.test/x?api_key=zzz');
    const item = useHistoryStore.getState().history[0];
    if (item?.request.type !== 'http') throw new Error('missing');
    expect(item.request.url).toContain('{{apiKey}}');
    expect(item.request.headers[0]?.value).toBe('Bearer {{token}}');
    expect(item.request.headers[1]?.value).toBe('');
    expect(JSON.stringify(item)).not.toContain('literal-secret-value');
  });

  it('blanks gRPC authorization metadata', () => {
    const grpc = {
      id: 'g1',
      type: 'grpc',
      name: 'g',
      url: 'localhost:50051',
      service: 'a.B',
      method: 'C',
      metadata: [
        { id: 'm1', key: 'authorization', value: 'Bearer grpc-secret-token', enabled: true },
        { id: 'm2', key: 'x-trace', value: 'ok', enabled: true },
      ],
    } as unknown as Request;
    useHistoryStore.getState().addHistoryItem(grpc);
    expect(JSON.stringify(useHistoryStore.getState().history[0])).not.toContain(
      'grpc-secret-token'
    );
  });

  it('masks resolved secret-variable values even under an innocuous query key', () => {
    useEnvironmentStore.setState({
      environments: [
        {
          id: 'e',
          name: 'e',
          variables: [
            { id: 'v', key: 'k', value: 'resolved-secret-value', enabled: true, secret: true },
          ],
        },
      ],
      activeEnvironmentId: 'e',
    } as never);
    useHistoryStore
      .getState()
      .addHistoryItem(httpRequest, undefined, 'https://api.test/x?q=resolved-secret-value&z=1');
    const url = useHistoryStore.getState().history[0]?.resolvedUrl ?? '';
    expect(url).not.toContain('resolved-secret-value');
    expect(url).toContain('z=1');
    expect(toHistoryResolvedUrl('https://a/?q=s3cr3t-value', ['s3cr3t-value'])).not.toContain(
      's3cr3t-value'
    );
  });

  it('masks secrets from the parent environment, the collection and folders of the send scope', () => {
    const secret = (key: string, value: string) => ({
      id: key,
      key,
      value,
      enabled: true,
      secret: true,
    });
    useEnvironmentStore.setState({
      environments: [
        { id: 'base', name: 'base', variables: [secret('baseKey', 'base-env-secret-value')] },
        { id: 'sub', name: 'sub', parentId: 'base', variables: [] },
      ],
      activeEnvironmentId: 'sub',
    } as never);
    const originalCollections = useCollectionStore.getState().collections;
    useCollectionStore.setState({
      collections: [
        {
          id: 'c1',
          name: 'C',
          variables: [secret('colKey', 'collection-secret-value')],
          items: [
            {
              id: 'f1',
              type: 'folder',
              name: 'F',
              variables: [secret('folderKey', 'folder-secret-value')],
              items: [{ id: 'r1', type: 'request', name: 'r', request: httpRequest }],
            },
          ],
        } as unknown as Collection,
      ],
    });
    try {
      useHistoryStore
        .getState()
        .addHistoryItem(
          httpRequest,
          undefined,
          'https://api.test/base-env-secret-value/x?q=collection-secret-value&f=folder-secret-value&z=1'
        );
      const url = useHistoryStore.getState().history[0]?.resolvedUrl ?? '';
      expect(url).not.toContain('base-env-secret-value');
      expect(url).not.toContain('collection-secret-value');
      expect(url).not.toContain('folder-secret-value');
      expect(url).toContain('z=1');
    } finally {
      useCollectionStore.setState({ collections: originalCollections });
    }
  });

  it('migration scrubs entries persisted before write-time redaction', async () => {
    const legacy = {
      history: [
        {
          id: 'old',
          timestamp: 1,
          request: { ...httpRequest },
          response,
          resolvedUrl: 'https://user:pw@api.test/x?api_key=abc',
        },
      ],
      favorites: [],
      pageSize: 20,
    };
    const migrated = (await useHistoryStore.persist
      .getOptions()
      .migrate?.(structuredClone(legacy), 3)) as unknown as typeof legacy;
    const json = JSON.stringify(migrated);
    for (const leaked of ['Bearer secret', 'pw@', 'abc', '"sid=1"']) {
      expect(json).not.toContain(leaked);
    }
    expect(migrated.history[0]?.id).toBe('old');
    // Idempotent and tolerant of junk entries.
    expect(() => scrubHistoryItem({ id: 'x', timestamp: 0 } as never)).not.toThrow();
  });
});

describe('history redaction: structured auth block', () => {
  beforeEach(() => useHistoryStore.getState().clearHistory());

  const withAuth = (auth: unknown) => ({ ...httpRequest, auth }) as unknown as Request;

  it('blanks inline auth secrets but keeps SecretRef handles and {{var}} templates', () => {
    useHistoryStore.getState().addHistoryItem(
      withAuth({
        type: 'bearer',
        bearer: { token: { kind: 'inline', value: 'tok-plaintext' } },
        basic: { username: 'u', password: 'pw-plaintext' },
        apiKey: { key: 'X-Key', value: { kind: 'handle', id: 'h-1', label: 'k' }, in: 'header' },
        oauth2: { accessToken: { kind: 'inline', value: '{{access_token}}' } },
      })
    );
    const item = useHistoryStore.getState().history[0];
    const json = JSON.stringify(item);
    expect(json).not.toContain('tok-plaintext');
    expect(json).not.toContain('pw-plaintext');
    const auth = (item?.request as unknown as { auth: Record<string, Record<string, unknown>> })
      .auth;
    expect(auth.bearer?.token).toEqual({ kind: 'inline', value: '' });
    expect(auth.basic?.password).toBe('');
    expect(auth.basic?.username).toBe('u');
    expect(auth.apiKey?.value).toEqual({ kind: 'handle', id: 'h-1', label: 'k' });
    expect(auth.oauth2?.accessToken).toEqual({ kind: 'inline', value: '{{access_token}}' });
  });

  it('v5 migration removes inline auth plaintext already persisted by v4', async () => {
    const legacy = {
      history: [
        {
          id: 'old',
          timestamp: 1,
          request: withAuth({
            type: 'bearer',
            bearer: { token: { kind: 'inline', value: 'tok-plaintext' } },
            awsSignature: { secretKey: { kind: 'handle', id: 'aws-1' } },
          }),
        },
      ],
      favorites: [],
      pageSize: 20,
    };
    const migrated = (await useHistoryStore.persist
      .getOptions()
      .migrate?.(structuredClone(legacy), 4)) as unknown as typeof legacy;
    const json = JSON.stringify(migrated);
    expect(json).not.toContain('tok-plaintext');
    expect(json).toContain('"aws-1"');
    expect(useHistoryStore.persist.getOptions().version).toBe(5);
  });
});
