import { expect, it } from 'vitest';
import type { AuthConfig, RequestSettings } from '@/types';
import { buildRedirectPolicy } from '../redirectPolicy';

const policy = (settings: Partial<RequestSettings>) =>
  buildRedirectPolicy(settings as RequestSettings, undefined);

it('sends only the redirect settings that were chosen', () => {
  expect(policy({})).toEqual({});
  expect(
    policy({
      followOriginalMethod: true,
      followAuthHeader: false,
      stripReferer: true,
      followRedirects: true,
      maxRedirects: 3,
    })
  ).toEqual({
    followOriginalMethod: true,
    followAuthHeader: false,
    stripReferer: true,
    maxRedirects: 3,
  });
});

it('follows nothing when redirects are off, whatever the maximum', () => {
  expect(policy({ followRedirects: false, maxRedirects: 3 })).toEqual({ maxRedirects: 0 });
});

it('names the auth header to drop when the origin changes', () => {
  const auth: AuthConfig = {
    type: 'api-key',
    apiKey: { key: 'X-Api-Key', value: 'v', in: 'header' },
  };
  expect(buildRedirectPolicy({} as RequestSettings, auth).stripOnOriginChange).toEqual([
    'X-Api-Key',
  ]);
});
