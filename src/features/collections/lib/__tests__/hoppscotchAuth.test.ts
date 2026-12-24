import { describe, expect, it } from 'vitest';
import type { AuthConfig } from '@/types';
import { hoppAuthToInternal } from '../importers/hoppscotchAuth';
import type { ImportWarning } from '../importers/types';

function convert(raw: Record<string, unknown> | undefined) {
  const warnings: ImportWarning[] = [];
  return { auth: hoppAuthToInternal(raw, 'Req', warnings), warnings };
}

describe('Hoppscotch auth', () => {
  it.each<[Record<string, unknown>, AuthConfig]>([
    [
      { authType: 'digest', username: 'u', password: 'p' },
      { type: 'digest', digest: { username: 'u', password: 'p' } },
    ],
    [
      {
        authType: 'aws-signature',
        accessKey: 'AK',
        secretKey: 'SK',
        serviceToken: 'ST',
        region: 'eu-west-1',
        serviceName: 's3',
      },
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
      {
        authType: 'oauth-2',
        grantTypeInfo: {
          grantType: 'PASSWORD',
          authEndpoint: 'https://auth.test/token',
          username: 'u',
          password: 'p',
        },
      },
      {
        type: 'oauth2',
        oauth2: {
          accessToken: '',
          grantType: 'password',
          tokenUrl: 'https://auth.test/token',
          username: 'u',
          password: 'p',
        },
      },
    ],
    [
      // A grant Restura lacks: the token still works, so it is kept.
      { authType: 'oauth-2', grantTypeInfo: { grantType: 'IMPLICIT', token: 'tok' } },
      { type: 'oauth2', oauth2: { accessToken: 'tok' } },
    ],
  ])('converts %j', (raw, auth) => {
    expect(convert(raw)).toEqual({ auth, warnings: [] });
  });

  // Fields Hoppscotch leaves out when they were never filled in.
  it.each<[string, AuthConfig]>([
    ['basic', { type: 'basic', basic: { username: '', password: '' } }],
    ['bearer', { type: 'bearer', bearer: { token: '' } }],
    ['api-key', { type: 'api-key', apiKey: { key: '', value: '', in: 'header' } }],
    ['digest', { type: 'digest', digest: { username: '', password: '' } }],
    ['oauth-2', { type: 'oauth2', oauth2: { accessToken: '' } }],
    [
      'aws-signature',
      {
        type: 'aws-signature',
        awsSignature: {
          accessKey: '',
          secretKey: '',
          region: 'us-east-1',
          service: 'execute-api',
        },
      },
    ],
  ])('keeps an unfilled %s with empty fields', (authType, auth) => {
    expect(convert({ authType })).toEqual({ auth, warnings: [] });
  });

  it.each([
    ['hawk', { authType: 'hawk' }],
    ['unknown', {}],
    ['basic', { authType: 'basic', username: 42 }],
    ['unknown', { username: 42 }],
  ])('reports auth it cannot read as %s: %j', (authType, raw) => {
    expect(convert(raw)).toEqual({
      auth: { type: 'none' },
      warnings: [{ kind: 'unsupported-auth', authType, requestName: 'Req' }],
    });
  });

  it.each([
    undefined,
    { authType: 'inherit' },
    { authType: 'none' },
    { authType: 'basic', authActive: false },
  ])('sets no auth, silently, for %j', (raw) => {
    expect(convert(raw)).toEqual({ auth: { type: 'none' }, warnings: [] });
  });
});
