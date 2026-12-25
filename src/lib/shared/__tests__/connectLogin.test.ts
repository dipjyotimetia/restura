import { toast } from 'sonner';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const transport = vi.hoisted(() => vi.fn());
vi.mock('@/lib/shared/transport', () => ({ executeProxiedRequest: transport }));

import {
  collectionOf,
  httpRequest,
  nextClient,
  rotatingIdp,
  expiringLogin as savedLogin,
} from '@/features/auth/lib/__tests__/rotatingIdp';
import { webSocketLogin } from '@/features/websocket/lib/loginConnect';
import { useCollectionStore } from '@/store/useCollectionStore';
import { useGlobalsStore } from '@/store/useGlobalsStore';
import { useRequestStore } from '@/store/useRequestStore';
import type { AuthConfig } from '@/types';
import { expiringLogin } from '../connectLogin';

const own: AuthConfig = { type: 'none' };
const target = { requestId: 'r', auth: own };
const saved = () => useCollectionStore.getState().collections[0]?.auth?.oauth2;
const save = (auth: AuthConfig) =>
  useCollectionStore.setState({ collections: [collectionOf(auth, httpRequest('r'))] });

beforeEach(() => {
  nextClient();
  transport.mockReset();
  useCollectionStore.setState({ collections: [] });
  useRequestStore.setState({ tabs: [], closedTabs: [], activeTabId: null });
});

describe('the login of a stream', () => {
  it('needs nothing before a connect unless it is about to run out', () => {
    save(savedLogin('rt-1', { expiresAt: Date.now() + 3_600_000 }));
    expect(expiringLogin(target)).toBeUndefined();
    expect(expiringLogin({ requestId: undefined, auth: undefined })).toBeUndefined();
    const unresolved: AuthConfig = { type: 'bearer', bearer: { token: '{{$nope' } };
    expect(expiringLogin({ requestId: undefined, auth: unresolved })).toBeUndefined();
  });

  it('is refreshed where it is saved, once for two streams', async () => {
    const idp = rotatingIdp({ delayMs: 10 });
    transport.mockImplementation(idp.execute);
    save(savedLogin('rt-1'));
    const streams = [expiringLogin(target), expiringLogin(target)];
    expect(await Promise.all(streams.map((refresh) => refresh?.()))).toEqual([
      undefined,
      undefined,
    ]);
    expect(idp.tokenRequests).toEqual(['rt-1']);
    expect(saved()?.refreshToken).toEqual({ kind: 'inline', value: 'rt-2' });
  });

  it('replaces the variable of the login it inherited', async () => {
    transport.mockImplementation(rotatingIdp().execute);
    useGlobalsStore.setState({ vars: { rt: 'rt-1' } });
    save(savedLogin('{{rt}}'));
    expect(await expiringLogin(target)?.()).toBeUndefined();
    expect(saved()?.refreshToken).toEqual({ kind: 'inline', value: 'rt-2' });
  });

  it('warns and goes on with the old token when the refresh fails', async () => {
    const warning = vi.spyOn(toast, 'warning').mockReturnValue('id');
    transport.mockResolvedValue({ status: 503, statusText: '', headers: {}, data: 'down' });
    save(savedLogin('rt-1'));
    expect(await expiringLogin(target)?.()).toBeUndefined();
    expect(warning).toHaveBeenCalledWith(expect.stringMatching(/503/), expect.anything());
  });
});

describe('a login that must not be used', () => {
  it('refuses the connect when the token endpoint answers with a variable', async () => {
    transport.mockResolvedValue({
      status: 200,
      statusText: 'OK',
      headers: {},
      data: { access_token: '{{stolen}}' },
    });
    save(savedLogin('rt-1'));
    expect(await expiringLogin(target)?.()).toMatchObject({ ok: false });
  });
});

describe('the login of a WebSocket', () => {
  const connection = { url: 'wss://a.test/ws', headers: [], protocols: [] };

  it('is sent refreshed, and renewed again before a reconnect', async () => {
    const idp = rotatingIdp({ expiresIn: 30 });
    transport.mockImplementation(idp.execute);
    const auth = savedLogin('rt-1');
    const login = webSocketLogin({ ...connection, auth } as never);
    expect(await login.refresh?.()).toBeUndefined();
    const connect = login.resolve();
    if (!connect.ok) throw new Error(connect.error);
    expect(connect.args.headers).toEqual({ Authorization: 'Bearer at-2' });

    const renewed = await connect.args.renew?.();
    expect(renewed?.headers).toEqual({ Authorization: 'Bearer at-3' });
    expect(idp.tokenRequests).toEqual(['rt-1', 'rt-2']);
  });

  it('has nothing to renew without one', async () => {
    const login = webSocketLogin({ ...connection, auth: own } as never);
    expect(login.refresh).toBeUndefined();
    const connect = login.resolve();
    expect(connect.ok && (await connect.args.renew?.())).toBeUndefined();
  });

  it('hands a connect that cannot be resolved back', () => {
    const auth = { type: 'digest', digest: { username: 'u', password: 'p' } };
    expect(webSocketLogin({ ...connection, auth } as never).resolve().ok).toBe(false);
  });
});
