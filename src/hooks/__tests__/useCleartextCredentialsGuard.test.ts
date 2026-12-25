import { describe, expect, it } from 'vitest';
import { needsCleartextConfirm } from '../useCleartextCredentialsGuard';

describe('needsCleartextConfirm', () => {
  const token = { headers: { Authorization: 'Bearer x' } };

  it('asks about a host on the network, not about this computer', () => {
    expect(needsCleartextConfirm('ws://10.0.0.5/ws', token)).toBe(true);
    expect(needsCleartextConfirm('http://api.corp.test', { force: true })).toBe(true);
    for (const host of ['127.0.0.1:8080', 'localhost', '[::1]:9', 'app.localhost']) {
      expect(needsCleartextConfirm(`ws://${host}/ws`, { force: true }), host).toBe(false);
    }
    expect(needsCleartextConfirm('wss://api.corp.test', { force: true })).toBe(false);
    expect(needsCleartextConfirm('ws://', { force: true })).toBe(true);
  });
});
