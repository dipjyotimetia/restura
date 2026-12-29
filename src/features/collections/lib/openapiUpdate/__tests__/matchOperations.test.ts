import { describe, expect, it } from 'vitest';
import type { ImportedOperation } from '@/types';
import { findRequests, type HttpItem, pairOperations } from '../matchOperations';

const operation = (place: string, operationId?: string): ImportedOperation => {
  const [method = '', path = ''] = place.split(' ');
  return {
    itemId: `${place} ${operationId}`,
    method,
    path,
    ...(operationId && { operationId }),
    request: {
      name: place,
      method,
      url: `{{baseUrl}}${path.replace(/\{([^}]+)\}/g, '{{$1}}')}`,
      headers: [],
      params: [],
      body: { type: 'none' },
      auth: { type: 'none' },
    },
  };
};

const paired = (before: ImportedOperation[], after: ImportedOperation[]) =>
  [...pairOperations(before, after)].map(([next, previous]) => [
    `${previous.method} ${previous.path}`,
    `${next.method} ${next.path}`,
  ]);

describe('pairOperations', () => {
  it('pairs by place first, also when the parameter was renamed', () => {
    expect(
      paired(
        [operation('GET /a', 'one'), operation('GET /b/{id}', 'two')],
        [operation('GET /a', 'two'), operation('GET /b/{key}', 'one')]
      )
    ).toEqual([
      ['GET /a', 'GET /a'],
      ['GET /b/{id}', 'GET /b/{key}'],
    ]);
  });

  it('pairs a moved operation by its ID, but not by a numbered one', () => {
    expect(paired([operation('GET /a', 'list')], [operation('PUT /b', 'list')])).toEqual([
      ['GET /a', 'PUT /b'],
    ]);
    expect(paired([operation('GET /a', 'list_1')], [operation('GET /b', 'list_1')])).toEqual([]);
  });

  it('does not guess when two operations have the same ID', () => {
    const before = [operation('GET /a', 'same')];
    expect(paired(before, [operation('GET /b', 'same'), operation('GET /c', 'same')])).toEqual([]);
  });
});

describe('findRequests', () => {
  const item = (method: string, url: string, name = url) =>
    ({
      id: `${method} ${url} ${name}`,
      name,
      type: 'request',
      request: { type: 'http', method, url },
    }) as HttpItem;
  const find = (
    operations: ImportedOperation[],
    items: HttpItem[],
    baseUrl = 'https://a.test/v1'
  ) => [...findRequests(operations, items, baseUrl)].map(([{ path }, { name }]) => [path, name]);

  it.each([
    '{{baseUrl}}/users/{{id}}',
    '{{staging}}/users/42',
    'https://a.test/v1/users/42?full=1',
    'https://other.test/users/42#x',
  ])('finds %s', (url) => {
    expect(find([operation('GET /users/{id}')], [item('GET', url)])).toEqual([
      ['/users/{id}', url],
    ]);
  });

  it.each(['{{baseUrl}}/admin/users/42', '{{baseUrl}}/users', 'users/42'])(
    'does not take %s for it',
    (url) => {
      expect(find([operation('GET /users/{id}')], [item('GET', url)])).toEqual([]);
    }
  );

  it('compares the method', () => {
    expect(find([operation('GET /users')], [item('POST', '{{baseUrl}}/users')])).toEqual([]);
  });

  it('gives a request to the most exact operation', () => {
    const operations = [operation('GET /users/{id}'), operation('GET /users/me')];
    expect(find(operations, [item('GET', 'https://a.test/v1/users/me')])).toEqual([
      ['/users/me', 'https://a.test/v1/users/me'],
    ]);
  });

  it('prefers the request that has the name of the operation', () => {
    const own = operation('POST /users');
    const url = '{{baseUrl}}/users';
    expect(
      find([own], [item('POST', url, 'Create admin'), item('POST', url, own.request.name)])
    ).toEqual([['/users', own.request.name]]);
  });
});
