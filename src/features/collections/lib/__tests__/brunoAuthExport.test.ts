import type { SecretValue } from '@shared/secrets/secret-ref';
import { describe, expect, it } from 'vitest';
import type { AuthConfig, CollectionItem, HttpRequest } from '@/types';
import { requestOf } from '../../../../../tests/helpers/requestOf';
import { exportBrunoCollection } from '../bruno-exporter';
import { authToBruno, unsetAuthToBruno } from '../brunoAuthExport';
import { importBrunoCollection } from '../importers/bruno';

const external = {
  kind: 'external',
  provider: 'azure-key-vault',
  profileId: 'p',
  secretId: 's',
} as const;

/** Export one request with `auth` to `.bru` text and import it again. */
async function throughBruno(auth: AuthConfig) {
  const request: HttpRequest = {
    id: 'r',
    name: 'r',
    type: 'http',
    method: 'GET',
    url: 'https://a.test',
    headers: [],
    params: [],
    body: { type: 'none' },
    auth,
  };
  const exported = await exportBrunoCollection({
    id: 'c',
    name: 'C',
    items: [{ id: 'i', name: 'r', type: 'request', request }],
  });
  if (exported.kind !== 'directory') throw new Error('expected directory output');
  const { collection } = await importBrunoCollection({
    kind: 'directory',
    entries: exported.entries,
  });
  return requestOf(collection.items[0]).auth;
}

const login = { username: 'u', password: 'p' };

describe('Restura auth as Bruno blocks', () => {
  it.each<[string, AuthConfig]>([
    ['digest', { type: 'digest', digest: login }],
    ['NTLM', { type: 'ntlm', ntlm: { ...login, domain: 'CORP' } }],
    ['WSSE', { type: 'wsse', wsse: login }],
    ['API key in the query', { type: 'api-key', apiKey: { key: 'k', value: 'v', in: 'query' } }],
    [
      'AWS with a session token',
      {
        type: 'aws-signature',
        awsSignature: {
          accessKey: 'AK',
          secretKey: 'SK',
          sessionToken: 'ST',
          region: 'eu-west-1',
          service: 's3',
        },
      },
    ],
    [
      'OAuth 1',
      {
        type: 'oauth1',
        oauth1: {
          consumerKey: 'ck',
          consumerSecret: 'cs',
          accessToken: 'at',
          accessTokenSecret: 'ats',
          signatureMethod: 'HMAC-SHA256',
          realm: 'r',
        },
      },
    ],
    [
      'OAuth 2 authorization code',
      {
        type: 'oauth2',
        oauth2: {
          accessToken: '',
          grantType: 'authorization_code',
          clientId: 'id',
          clientSecret: 'cs',
          redirectUri: 'https://cb.test',
          authorizationUrl: 'https://auth.test/authorize',
          tokenUrl: 'https://auth.test/token',
          scope: 'read',
        },
      },
    ],
    [
      'OAuth 2 password',
      {
        type: 'oauth2',
        oauth2: {
          accessToken: '',
          grantType: 'password',
          tokenUrl: 'https://auth.test/token',
          ...login,
        },
      },
    ],
  ])('%s survives export and import', async (_label, auth) => {
    expect(await throughBruno(auth)).toEqual(auth);
  });

  it('writes an OAuth 2 device token as a bearer token, since Bruno has no device grant', async () => {
    expect(
      await throughBruno({
        type: 'oauth2',
        oauth2: { accessToken: 'tok', grantType: 'device_code', clientId: 'id' },
      })
    ).toEqual({ type: 'bearer', bearer: { token: 'tok' } });
  });

  it('keeps the token of an OAuth 2 grant beside its settings', () => {
    expect(
      authToBruno(
        { type: 'oauth2', oauth2: { accessToken: 'tok', grantType: 'client_credentials' } },
        true
      )?.blocks
    ).toEqual({ oauth2: { grantType: 'client_credentials', accessToken: 'tok' } });
  });

  it('keeps the NTLM workstation', () => {
    expect(
      authToBruno({ type: 'ntlm', ntlm: { ...login, workstation: 'PC1' } }, true)?.blocks
    ).toEqual({ ntlm: { ...login, workstation: 'PC1' } });
  });

  it.each<[string, SecretValue, string]>([
    ['typed text', 'pw', 'pw'],
    ['an inline value', { kind: 'inline', value: 'pw' }, 'pw'],
    ['a labelled handle', { kind: 'handle', id: 'h1', label: 'Prod' }, '{{handle:Prod}}'],
    ['a handle without a label', { kind: 'handle', id: 'h1' }, '{{handle:h1}}'],
    ['a vault reference', external, '{{external:azure-key-vault:p:s}}'],
    [
      'a vault reference to one field',
      { ...external, selector: 'pw' },
      '{{external:azure-key-vault:p:s:pw}}',
    ],
  ])('writes %s without revealing a stored secret', (_label, token, text) => {
    expect(authToBruno({ type: 'bearer', bearer: { token } }, true)?.blocks).toEqual({
      bearer: { token: text },
    });
  });

  // A type picked in the editor whose fields were never filled in.
  it.each<[AuthConfig['type'], string, object]>([
    ['basic', 'basic', { username: '', password: '' }],
    ['bearer', 'bearer', { token: '' }],
    ['api-key', 'apikey', { key: '', value: '', placement: 'header' }],
    ['aws-signature', 'awsv4', { accessKeyId: '', secretAccessKey: '', region: '', service: '' }],
    ['digest', 'digest', { username: '', password: '' }],
    ['oauth2', 'oauth2', {}],
    ['oauth1', 'oauth1', { consumerKey: '', consumerSecret: '' }],
    ['ntlm', 'ntlm', { username: '', password: '' }],
    ['wsse', 'wsse', { username: '', password: '' }],
  ])('writes an unfilled %s as an empty block', (type, block, fields) => {
    expect(authToBruno({ type }, true)).toEqual({
      blocks: { [block]: fields },
      discriminator: block,
    });
  });

  it('refuses an auth type Bruno lacks in strict mode and leaves it out otherwise', () => {
    const odd = { type: 'hawk' } as unknown as AuthConfig;
    expect(() => authToBruno(odd, true)).toThrow("does not support auth type 'hawk'");
    expect(authToBruno(odd, false)).toBeNull();
    expect(authToBruno({ type: 'none' }, true)).toBeNull();
  });
});

describe('a request without auth below a collection with one', () => {
  const inherits = (item: object) => unsetAuthToBruno(item as CollectionItem, true)?.discriminator;
  const request = (auth: AuthConfig) => ({
    id: 'i',
    type: 'request',
    name: 'r',
    request: { auth },
  });

  it('is written as `inherit`, or as `none` when it is set to No Auth', () => {
    expect(inherits(request({ type: 'none' }))).toBe('inherit');
    expect(inherits(request({ type: 'none', inherit: false }))).toBe('none');
    expect(inherits({ ...request({ type: 'none' }), _postman: { noauth: true } })).toBe('none');
    expect(unsetAuthToBruno(request({ type: 'none' }) as CollectionItem, false)).toBeNull();
  });
});
