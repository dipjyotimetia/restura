import { importPostmanCollection } from '@shared/collections/postman';
import { exportPostmanV21 } from '@shared/collections/postman/export-v2';
import { exportPostmanV3Tree } from '@shared/collections/postman/export-v3';
import { internalToOC } from '@shared/opencollection/from-internal';
import {
  parseOpenCollectionYAML,
  serializeOpenCollectionYAML,
} from '@shared/opencollection/serializer';
import { ocToInternal } from '@shared/opencollection/to-internal';
import { describe, expect, it } from 'vitest';
import type { AuthConfig, Collection, HttpRequest, KeyValue } from '@/types';
import { exportBrunoCollection } from '../bruno-exporter';
import { importBrunoCollection } from '../importers/bruno';
import { parseCurlCommand } from '../importers/curl';
import { hoppAuthToInternal } from '../importers/hoppscotchAuth';
import { importInsomniaCollection } from '../importers/insomnia';

/** What a request sends that a file format is easily silent about. */

const row = (key: string, value: string, over: Partial<KeyValue> = {}): KeyValue => ({
  id: key,
  key,
  value,
  enabled: true,
  ...over,
});

function collectionWith(over: Partial<HttpRequest>): Collection {
  const request: HttpRequest = {
    id: 'r',
    name: 'r',
    type: 'http',
    method: 'GET',
    url: 'https://a.test/svc',
    headers: [],
    params: [],
    body: { type: 'none' },
    auth: { type: 'none' },
    ...over,
  };
  return { id: 'c', name: 'c', items: [{ id: 'i', name: 'r', type: 'request', request }] };
}

const first = (collection: Collection) => collection.items[0]?.request as HttpRequest;

const formats: Array<[string, (collection: Collection) => Promise<HttpRequest> | HttpRequest]> = [
  [
    'Postman v2.1',
    (c) => first(importPostmanCollection(exportPostmanV21(c).collection).collection),
  ],
  ['Postman v3', (c) => first(importPostmanCollection(exportPostmanV3Tree(c).tree).collection)],
  [
    'OpenCollection',
    (c) =>
      first(ocToInternal(parseOpenCollectionYAML(serializeOpenCollectionYAML(internalToOC(c))))),
  ],
];

describe('OAuth 2.0 client authentication', () => {
  const login = (clientAuthentication?: 'basic' | 'body'): AuthConfig => ({
    type: 'oauth2',
    oauth2: {
      accessToken: 'at',
      grantType: 'client_credentials',
      clientId: 'id',
      clientSecret: 'sec',
      tokenUrl: 'https://idp.test/token',
      ...(clientAuthentication ? { clientAuthentication } : {}),
    },
  });

  it.each(formats)('survives export and import: %s', async (_name, roundTrip) => {
    for (const choice of ['basic', 'body', undefined] as const) {
      const { auth } = await roundTrip(collectionWith({ auth: login(choice) }));
      expect(auth.oauth2?.clientAuthentication).toBe(choice);
    }
  });

  it('survives Bruno, whose default is the header', async () => {
    const throughBruno = async (auth: AuthConfig) => {
      const exported = await exportBrunoCollection(collectionWith({ auth }));
      if (exported.kind !== 'directory') throw new Error('expected directory output');
      const { entries } = exported;
      const result = await importBrunoCollection({ kind: 'directory', entries });
      return first(result.collection).auth.oauth2?.clientAuthentication;
    };
    expect(await throughBruno(login('basic'))).toBe('basic');
    expect((await throughBruno(login())) ?? 'body').toBe('body');
  });

  it('is read from Insomnia and Hoppscotch', () => {
    const insomnia = (credentialsInBody: boolean) => {
      const { collection } = importInsomniaCollection({
        _type: 'export',
        __export_format: 4,
        resources: [
          {
            _id: 'req',
            _type: 'request',
            name: 'R',
            method: 'GET',
            url: 'u',
            authentication: { type: 'oauth2', grantType: 'client_credentials', credentialsInBody },
          },
        ],
      });
      return first(collection).auth.oauth2?.clientAuthentication;
    };
    expect(insomnia(false)).toBe('basic');
    expect(insomnia(true)).toBeUndefined();

    const hoppscotch = (clientAuthentication: string) =>
      hoppAuthToInternal(
        {
          authType: 'oauth-2',
          grantTypeInfo: { grantType: 'CLIENT_CREDENTIALS', clientAuthentication },
        },
        'R',
        []
      ).oauth2?.clientAuthentication;
    expect(hoppscotch('AS_BASIC_AUTH_HEADERS')).toBe('basic');
    expect(hoppscotch('IN_BODY')).toBeUndefined();
  });
});

describe('a query name without "="', () => {
  const params = [
    row('wsdl', '', { nameOnly: true }),
    row('empty', ''),
    row('a', '1'),
    row('off', '', { enabled: false }),
  ];

  it.each(formats)('stays apart from an empty value: %s', async (_name, roundTrip) => {
    const request = await roundTrip(collectionWith({ params }));
    const named = new Map(
      [...request.params].filter((p) => p.enabled).map((p) => [p.key, p.nameOnly === true])
    );
    expect(named).toEqual(
      new Map([
        ['wsdl', true],
        ['empty', false],
        ['a', false],
      ])
    );
  });

  it('is read from a cURL command', () => {
    const { result } = parseCurlCommand("curl 'https://a.test/svc?wsdl&empty=&a=1'");
    expect(first(result.collection).params.map((p) => [p.key, p.nameOnly === true])).toEqual([
      ['wsdl', true],
      ['empty', false],
      ['a', false],
    ]);
  });
});
