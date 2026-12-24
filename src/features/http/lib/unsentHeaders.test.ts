import { sanitizeRequestHeaders } from '@shared/protocol/header-policy';
import { describe, expect, it } from 'vitest';
import { unsentHeaderReason } from './unsentHeaders';

describe('unsentHeaderReason', () => {
  it.each(['Host', 'content-length', 'Connection', 'Proxy-Authorization', 'Accept', 'X-Id'])(
    '%s: a reason exactly when the request policy drops it',
    (name) => {
      const sent = name in sanitizeRequestHeaders({ [name]: 'x' });
      expect(unsentHeaderReason(name) === undefined).toBe(sent);
    }
  );

  it('says where the value comes from instead', () => {
    expect(unsentHeaderReason(' host ')).toBe('Host always comes from the URL.');
    expect(unsentHeaderReason('Keep-Alive')).toMatch(/^Keep-Alive belongs to the connection/);
  });
});
