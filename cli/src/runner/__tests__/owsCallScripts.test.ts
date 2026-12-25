import type { HttpRequest } from '@shared/types';
import { describe, expect, it, vi } from 'vitest';
import type { LoadedCollection, LoadedRequestOf } from '../collectionLoader';
import type { ExecuteOutcome } from '../executors/types';
import { createOwsCallScripts } from '../owsCallScripts';

const collection: LoadedCollection = {
  meta: {
    name: 'C',
    variables: [
      { key: 'host', value: 'collection', enabled: true },
      { key: 'off', value: 'x', enabled: false },
    ],
  },
  requests: [],
  format: 'opencollection-dir',
};

const item = (over: Partial<HttpRequest>): LoadedRequestOf<'http'> => ({
  relativePath: 'get.yaml',
  folderPath: [],
  folderVariables: { host: 'folder' },
  type: 'http',
  request: {
    id: 'r',
    name: 'Get',
    type: 'http',
    method: 'GET',
    url: 'https://example.test/{{host}}',
    headers: [],
    params: [],
    body: { type: 'none' },
    auth: { type: 'none' },
    ...over,
  },
});

const ok: ExecuteOutcome = {
  status: 200,
  passed: true,
  durationMs: 1,
  bodyBytes: 9,
  responseHeaders: { 'content-type': 'application/json' },
  responseBody: '{"token":"t-1"}',
};

describe('scripts of a workflow call in the CLI', () => {
  it('sends with the pre-request writes and hands the test writes to the next call', async () => {
    const scripts = createOwsCallScripts({ env: 'e' }, collection);
    expect(scripts.initial).toEqual({ env: 'e', host: 'collection' });
    const send = vi.fn(async () => ok);
    const first = await scripts.run(
      item({
        preRequestScript:
          "pm.environment.set('stamp', 'now'); pm.request.headers.add({key:'X', value:'1'});",
        testScript: `pm.test('fine', () => pm.expect(pm.response.code).to.equal(200));
          pm.collectionVariables.set('token', pm.response.json().token);
          pm.environment.unset('env');`,
      }),
      { ...scripts.initial, step: 's' },
      send
    );
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        request: expect.objectContaining({
          headers: [expect.objectContaining({ key: 'X', value: '1' })],
        }),
      }),
      expect.objectContaining({ host: 'folder', stamp: 'now', step: 's' })
    );
    expect(first.outcome).toBe(ok);
    expect(first.fold).toMatchObject({
      assertions: [{ name: 'fine', passed: true }],
      errorText: undefined,
    });
    expect(first.changed).toMatchObject({ stamp: 'now', token: 't-1' });

    const second = await scripts.run(
      item({
        testScript:
          "pm.test('sees it', () => pm.expect(pm.environment.get('stamp')).to.equal('now'))",
      }),
      { ...scripts.initial, ...first.changed },
      send
    );
    expect(send).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({ token: 't-1', stamp: 'now' })
    );
    expect(second.fold.assertions).toEqual([expect.objectContaining({ passed: true })]);
    expect(second.changed).toEqual({});
  });

  it('reports a failed test and a crashed script', async () => {
    const scripts = createOwsCallScripts({}, { ...collection, meta: { name: 'C' } });
    const { fold } = await scripts.run(
      item({
        preRequestScript: 'nope();',
        testScript: "pm.test('must be 2', () => pm.expect(1).to.eql(2));",
      }),
      {},
      async () => ok
    );
    expect(fold.errorText).toMatch(/nope/);
    expect(fold.assertions).toEqual([
      expect.objectContaining({ name: 'must be 2', passed: false }),
    ]);
  });

  it('sends nothing after pm.execution.skipRequest()', async () => {
    const send = vi.fn(async () => ok);
    const run = await createOwsCallScripts({}, collection).run(
      item({ preRequestScript: 'pm.execution.skipRequest();', testScript: 'nope();' }),
      {},
      send
    );
    expect(run).toEqual({
      fold: { assertions: [], errors: [], errorText: undefined },
      changed: {},
    });
    expect(send).not.toHaveBeenCalled();
  });

  it('fills response variables without a test script', async () => {
    const run = await createOwsCallScripts({}, collection).run(
      item({
        responseVariables: [
          {
            id: 'v',
            name: 'token',
            source: 'body',
            expression: '$.token',
            scope: 'session',
            enabled: true,
          },
        ] as unknown as HttpRequest['responseVariables'],
      }),
      {},
      async () => ok
    );
    expect(run.changed).toEqual({ token: 't-1' });
  });
});
