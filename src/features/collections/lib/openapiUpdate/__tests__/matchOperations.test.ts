import { describe, expect, it } from 'vitest';
import type { ImportedOperation } from '@/types';
import { type HttpItem, OperationFinder, pairOperations } from '../matchOperations';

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

describe('OperationFinder', () => {
  const item = (method: string, url: string, name = url) =>
    ({
      id: `${method} ${url} ${name}`,
      name,
      type: 'request',
      request: { type: 'http', method, url },
    }) as HttpItem;
  const find = (operations: ImportedOperation[], items: HttpItem[], open = operations) =>
    [...new OperationFinder(operations, ['https://a.test/v1']).find(new Set(open), items)].map(
      ([{ path }, { name }]) => [path, name]
    );
  const user = operation('GET /users/{id}');

  it.each([
    '{{baseUrl}}/users/{{id}}',
    '{{baseUrl2}}/users/42',
    'https://a.test/v1/users/42?full=1',
  ])('finds %s', (url) => {
    expect(find([user], [item('GET', url)])).toEqual([['/users/{id}', url]]);
  });

  it.each(['{{baseUrl}}/admin/users/42', '{{baseUrl}}/users', 'users/42'])(
    'does not take %s for it',
    (url) => {
      expect(find([user], [item('GET', url)])).toEqual([]);
    }
  );

  it.each(['{{staging}}/users/42', 'https://other.test/users/42#x'])(
    'takes %s, on another server, only by its name',
    (url) => {
      expect(find([user], [item('GET', url)])).toEqual([]);
      expect(find([user], [item('GET', url, user.request.name)])).toEqual([
        ['/users/{id}', user.request.name],
      ]);
    }
  );

  it('compares the method', () => {
    expect(find([operation('GET /users')], [item('POST', '{{baseUrl}}/users')])).toEqual([]);
  });

  it('gives a request to the most exact operation, also when that one has a request', () => {
    const me = operation('GET /users/me');
    const own = item('GET', 'https://a.test/v1/users/me');
    expect(find([user, me], [own])).toEqual([['/users/me', own.name]]);
    expect(find([user, me], [own], [user])).toEqual([]);
  });

  it('prefers the request that has the name of the operation', () => {
    const own = operation('POST /users');
    const url = '{{baseUrl}}/users';
    expect(
      find([own], [item('POST', url, 'Create admin'), item('POST', url, own.request.name)])
    ).toEqual([['/users', own.request.name]]);
  });

  it('gives two operations at one URL a request each', () => {
    const [one, two] = [operation('PUT /a', 'one'), operation('PUT /a', 'two')];
    const requests = ['x', 'y'].map((name) => item('PUT', '{{baseUrl}}/a', name));
    expect(find([one, two], requests)).toEqual([
      ['/a', 'x'],
      ['/a', 'y'],
    ]);
  });
});
