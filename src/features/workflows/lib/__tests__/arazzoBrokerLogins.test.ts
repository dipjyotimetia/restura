import { describe, expect, it, vi } from 'vitest';
import {
  arazzoLoginStorageKey,
  desktopLoginResolver,
  removeArazzoBrokerLogins,
  saveArazzoBrokerLogin,
} from '../arazzoBrokerLogins';

describe('Arazzo broker logins (desktop)', () => {
  it('stores a typed password in main only and keeps just the user name and mechanism', async () => {
    const put = vi.fn(async (_key: string, _value: string, _label?: string) => undefined);
    const login = await saveArazzoBrokerLogin(
      { id: 'd' },
      'events.kafka',
      { username: ' svc ', mechanism: 'scram-sha-512', password: 'p4ss' },
      put
    );
    expect(login).toEqual({ username: 'svc', mechanism: 'SCRAM-SHA-512', hasPassword: true });
    expect(JSON.stringify(login)).not.toContain('p4ss');
    expect(put).toHaveBeenCalledWith(
      arazzoLoginStorageKey('d', 'events.kafka'),
      'p4ss',
      'Arazzo broker login events.kafka'
    );
  });

  it('keeps the saved password when the field is left empty, and validates input', async () => {
    const put = vi.fn(async (_key: string, _value: string, _label?: string) => undefined);
    const document = {
      id: 'd',
      brokerLogins: { events: { username: 'old', hasPassword: true } },
    };
    await expect(
      saveArazzoBrokerLogin(document, 'events', { username: 'new', password: '' }, put)
    ).resolves.toEqual({ username: 'new', hasPassword: true });
    expect(put).not.toHaveBeenCalled();
    await expect(
      saveArazzoBrokerLogin(document, 'events', { username: '', password: 'x' }, put)
    ).rejects.toThrow(/user name/);
    await expect(
      saveArazzoBrokerLogin(
        document,
        'events',
        { username: 'u', mechanism: 'GSSAPI', password: '' },
        put
      )
    ).rejects.toThrow(/PLAIN/);
  });

  it('removes every stored password of a document', async () => {
    const remove = vi.fn(async (_key: string) => undefined);
    await removeArazzoBrokerLogins(
      {
        id: 'd',
        brokerLogins: {
          a: { username: 'u', hasPassword: true },
          'b.c': { username: 'v', hasPassword: false },
        },
      },
      undefined,
      remove
    );
    expect(remove.mock.calls.map((call) => call[0])).toEqual([
      'arazzo:d:a:password',
      'arazzo:d:b.c:password',
    ]);
  });

  it('removes only the named login, ignores a failing removal, and handles no logins', async () => {
    const remove = vi.fn(async (key: string) => {
      if (key.includes(':a:')) throw new Error('gone');
    });
    await expect(
      removeArazzoBrokerLogins(
        { id: 'd', brokerLogins: { a: { username: 'u', hasPassword: true } } },
        'a',
        remove
      )
    ).resolves.toBeUndefined();
    expect(remove).toHaveBeenCalledWith('arazzo:d:a:password');
    remove.mockClear();
    await removeArazzoBrokerLogins({ id: 'd' }, undefined, remove);
    expect(remove).not.toHaveBeenCalled();
  });

  it('resolves no login for a broker the user never saved one for', () => {
    const resolve = desktopLoginResolver({
      id: 'd',
      brokerLogins: { 'other.server': { username: 'u', hasPassword: true } },
    });
    expect(
      resolve({
        kind: 'message',
        source: 'events',
        action: 'send',
        protocol: 'kafka',
        serverName: 'local',
        serverUrl: 'kafka://h:9092',
        address: 'orders',
        requiresAuth: false,
      })
    ).toBeUndefined();
  });
});
