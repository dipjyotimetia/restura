import { describe, expect, it } from 'vitest';
import type { AuthConfig, Collection } from '../types';
import { authFromInternal } from './auth-from-internal';
import { authToInternal } from './auth-to-internal';
import { internalToOC } from './from-internal';
import { parseOpenCollectionYAML, serializeOpenCollectionYAML } from './serializer';
import { ocToInternal } from './to-internal';

type OAuth2 = NonNullable<AuthConfig['oauth2']>;

// `Required`: a setting added to the type has to be added here, and then survive.
const EVERY_SETTING: Required<OAuth2> = {
  accessToken: 'at',
  tokenType: 'Bearer',
  clientId: 'id',
  clientSecret: 'cs',
  clientAuthentication: 'basic',
  tokenUrl: 'https://idp.test/token',
  authorizationUrl: 'https://idp.test/authorize',
  scope: 'read write',
  grantType: 'authorization_code',
  refreshToken: 'rt',
  deviceAuthorizationUrl: 'https://idp.test/device',
  redirectUri: 'http://127.0.0.1:8765/callback',
  issuer: 'https://idp.test',
  username: 'u',
  password: 'p',
  expiresAt: 1_800_000_000_000,
  scopes: ['read', 'write'],
};

const read = (auth: object) => authToInternal({ type: 'oauth2', ...auth }).oauth2;

const collectionWith = (oauth2: OAuth2): Collection => ({
  id: 'c',
  name: 'C',
  auth: { type: 'oauth2', oauth2 },
  items: [
    { id: 'f', name: 'F', type: 'folder', auth: { type: 'oauth2', oauth2 }, items: [] },
    {
      id: 'i',
      name: 'R',
      type: 'request',
      request: {
        id: 'r',
        name: 'R',
        type: 'http',
        method: 'GET',
        url: 'https://api.test',
        headers: [],
        params: [],
        body: { type: 'none' },
        auth: { type: 'oauth2', oauth2 },
      },
    },
  ],
});

describe('OAuth 2.0 settings on import', () => {
  it('brings every setting back from an exported YAML file', () => {
    const yaml = serializeOpenCollectionYAML(internalToOC(collectionWith(EVERY_SETTING)));
    const loaded = ocToInternal(parseOpenCollectionYAML(yaml));
    const request = loaded.items[1]?.request;
    expect(loaded.auth?.oauth2).toEqual(EVERY_SETTING);
    expect(loaded.items[0]?.auth?.oauth2).toEqual(EVERY_SETTING);
    expect(request && 'auth' in request && request.auth?.oauth2).toEqual(EVERY_SETTING);
  });

  it.each(['authorization_code', 'client_credentials', 'password', 'device_code'] as const)(
    'keeps the %s grant',
    (grantType) => {
      expect(read({ grantType })).toEqual({ accessToken: '', grantType });
    }
  );

  it('ignores values that are not of the setting', () => {
    expect(
      read({ grantType: 'implicit', expiresAt: 'soon', scopes: ['a', 1], refreshToken: { a: 1 } })
    ).toEqual({ accessToken: '' });
    expect(read({ expiresAt: '' })).toEqual({ accessToken: '' });
    expect(read({ expiresAt: '1800000000000', password: 123 })).toEqual({
      accessToken: '',
      expiresAt: 1_800_000_000_000,
      password: '123',
    });
  });

  it('reads the authorization code flow of the schema', () => {
    expect(
      read({
        flow: 'authorization_code',
        authorizationUrl: 'https://idp.test/authorize',
        accessTokenUrl: 'https://idp.test/token',
        callbackUrl: 'http://127.0.0.1/cb',
        credentials: { clientId: 'id', clientSecret: 'cs', placement: 'basic_auth_header' },
        scope: 'read',
      })
    ).toEqual({
      accessToken: '',
      grantType: 'authorization_code',
      authorizationUrl: 'https://idp.test/authorize',
      tokenUrl: 'https://idp.test/token',
      redirectUri: 'http://127.0.0.1/cb',
      clientId: 'id',
      clientSecret: 'cs',
      clientAuthentication: 'basic',
      scope: 'read',
    });
  });

  it('reads the other flows of the schema', () => {
    expect(
      read({
        flow: 'resource_owner_password_credentials',
        credentials: { clientId: 42, placement: 'body' },
        resourceOwner: { username: 'u', password: 'p' },
      })
    ).toEqual({
      accessToken: '',
      grantType: 'password',
      clientId: '42',
      clientAuthentication: 'body',
      username: 'u',
      password: 'p',
    });
    expect(read({ flow: 'client_credentials' })?.grantType).toBe('client_credentials');
    expect(read({ flow: 'implicit', credentials: { clientId: 'id' } })).toEqual({
      accessToken: '',
      clientId: 'id',
    });
  });

  it('prefers what Restura wrote over the schema field for the same setting', () => {
    expect(
      read({
        flow: 'client_credentials',
        grantType: 'password',
        credentials: { clientId: 'old', clientSecret: 'old' },
        clientId: 'new',
      })
    ).toEqual({ accessToken: '', grantType: 'password', clientId: 'new', clientSecret: 'old' });
  });

  it('reads a schema field that was filled in beside a blank one of Restura', () => {
    const credentials = { clientSecret: '{{s}}' };
    const resourceOwner = { password: '{{p}}' };
    expect(read({ clientSecret: '', password: '', credentials, resourceOwner })).toEqual({
      accessToken: '',
      clientSecret: '{{s}}',
      password: '{{p}}',
    });
  });

  it('leaves out the expiry of a token that a variable supplies', () => {
    const supplied = { accessToken: '{{token}}', expiresAt: 1 };
    expect(read(supplied)).toEqual({ accessToken: '{{token}}' });
    expect(read({ ...supplied, refreshToken: '{{handle:x}}' })).not.toHaveProperty('expiresAt');
    expect(read({ ...supplied, refreshToken: '{{rt}}' })).toHaveProperty('expiresAt', 1);
  });
});

describe('a collection imported before these settings were read', () => {
  const document = internalToOC(collectionWith(EVERY_SETTING));
  const { accessToken, tokenType, clientId, clientSecret, clientAuthentication } = EVERY_SETTING;
  const { tokenUrl, authorizationUrl, scope } = EVERY_SETTING;
  const partial: OAuth2 = {
    accessToken,
    tokenType,
    clientId,
    clientSecret,
    clientAuthentication,
    tokenUrl,
    authorizationUrl,
    scope,
  };
  const importedBefore = () => {
    const loaded = ocToInternal(document);
    loaded.auth = { type: 'oauth2', oauth2: partial };
    const [folder] = loaded.items;
    if (folder) folder.auth = { type: 'oauth2', oauth2: partial };
    return loaded;
  };

  it('still exports the settings its file has', () => {
    expect(internalToOC(importedBefore())).toEqual(document);
  });

  it('exports an edit', () => {
    const edited: AuthConfig = { type: 'oauth2', oauth2: { ...partial, clientId: 'other' } };
    const out = internalToOC({ ...importedBefore(), auth: edited });
    expect((out as { request?: { auth?: unknown } }).request?.auth).toEqual(
      authFromInternal(edited)
    );
  });
});
