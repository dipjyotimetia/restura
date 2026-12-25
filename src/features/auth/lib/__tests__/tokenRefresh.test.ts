import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useWebSocketStore } from '@/features/websocket/store/useWebSocketStore';
import { useCollectionStore } from '@/store/useCollectionStore';
import { useRequestStore } from '@/store/useRequestStore';
import type { AuthConfig, RequestTab } from '@/types';

// The refresh goes through the app's HTTP transport (Worker / Electron IPC),
// never a direct renderer fetch.
const transport = vi.hoisted(() => vi.fn());
vi.mock('@/lib/shared/transport', () => ({
  executeProxiedRequest: (...args: unknown[]) => transport(...args),
}));

import { shouldRefreshOAuth2 } from '../loginSessions';
import { refreshForSend, refreshOAuth2Auth } from '../tokenRefresh';
import {
  collectionOf,
  expiringLogin,
  httpRequest,
  nextClient,
  rotatingIdp,
  TOKEN_URL,
} from './rotatingIdp';

const externalRef = {
  kind: 'external' as const,
  provider: 'aws-secrets-manager' as const,
  profileId: 'prof',
  secretId: 'sid',
};
const handle = { kind: 'handle' as const, id: 'h' };

const answer = (data: unknown, status = 200) => ({ status, statusText: '', headers: {}, data });
const tab = (id: string, auth: AuthConfig, over: Partial<RequestTab> = {}): RequestTab => ({
  id,
  request: httpRequest(`req-${id}`, auth),
  isDirty: false,
  ...over,
});
const tabAuth = (id: string) =>
  useRequestStore.getState().tabs.find((t) => t.id === id)?.request.auth.oauth2;
const inline = (value: string) => ({ kind: 'inline', value });
const collection = () => useCollectionStore.getState().collections[0];

let clientId = '';
beforeEach(() => {
  clientId = nextClient();
  transport.mockReset();
  useCollectionStore.setState({ collections: [] });
  useRequestStore.setState({ tabs: [], closedTabs: [], activeTabId: null });
  useWebSocketStore.setState({ connections: {} });
});

describe('shouldRefreshOAuth2', () => {
  it('only refreshes an OAuth 2.0 login that has all it takes and is about to expire', () => {
    const cases: Array<[AuthConfig, boolean]> = [
      [{ type: 'bearer', bearer: { token: 'tok' } }, false],
      [{ type: 'oauth2' }, false],
      [expiringLogin(''), false],
      [expiringLogin('rt', { expiresAt: 0 }), false],
      [expiringLogin('rt', { expiresAt: Date.now() + 120_000 }), false],
      [expiringLogin('rt', { expiresAt: Date.now() + 30_000 }), true],
      [expiringLogin('rt', { expiresAt: Date.now() - 1_000 }), true],
    ];
    for (const [auth, expected] of cases) expect(shouldRefreshOAuth2(auth)).toBe(expected);
  });

  it('leaves out a secret that is not readable here, or a variable that did not resolve', () => {
    for (const secret of [externalRef, handle, '{{kept-by-main}}']) {
      expect(shouldRefreshOAuth2({ ...expiringLogin('rt', { refreshToken: secret }) })).toBe(false);
      expect(shouldRefreshOAuth2({ ...expiringLogin('rt', { clientSecret: secret }) })).toBe(false);
    }
  });
});

describe('refreshOAuth2Auth', () => {
  it('returns a login that is still good as it is', async () => {
    const auth = expiringLogin('rt-1', { expiresAt: Date.now() + 120_000 });
    await expect(refreshOAuth2Auth(auth)).resolves.toBe(auth);
    expect(transport).not.toHaveBeenCalled();
  });

  it('sends the refresh through the app transport with the login’s client settings', async () => {
    transport.mockResolvedValue(answer({ access_token: 'new', expires_in: 3600 }));
    const auth = expiringLogin('rt-1', {
      clientSecret: 's3',
      clientAuthentication: 'basic',
      scope: 'read',
    });
    const fresh = await refreshOAuth2Auth(auth);
    const [spec] = transport.mock.calls[0] as [Record<string, unknown>];
    expect(spec).toMatchObject({
      method: 'POST',
      url: TOKEN_URL,
      headers: { authorization: `Basic ${btoa(`${clientId}:s3`)}` },
      data: 'grant_type=refresh_token&refresh_token=rt-1&scope=read',
    });
    // No new refresh token was issued: the old one stays.
    expect(fresh.oauth2).toMatchObject({ accessToken: 'new', refreshToken: 'rt-1' });
    expect(fresh.oauth2?.expiresAt).toBeGreaterThan(Date.now() + 3_500_000);
  });

  it('drops the old expiry when the answer names none, or every send would refresh', async () => {
    useRequestStore.setState({ tabs: [tab('a', expiringLogin('rt-1'))] });
    transport.mockResolvedValue(answer({ access_token: 'new', token_type: 'DPoP' }));
    const fresh = await refreshOAuth2Auth(expiringLogin('rt-1'));
    expect(fresh.oauth2?.expiresAt).toBeUndefined();
    expect(tabAuth('a')).toMatchObject({ accessToken: inline('new'), tokenType: 'DPoP' });
    expect(tabAuth('a')?.expiresAt).toBeUndefined();
  });

  it('refreshes a login once for everyone who asks at the same time', async () => {
    const idp = rotatingIdp({ delayMs: 10 });
    transport.mockImplementation(idp.execute);
    const all = await Promise.all(
      Array.from({ length: 5 }, () => refreshOAuth2Auth(expiringLogin('rt-1')))
    );
    expect(idp.tokenRequests).toEqual(['rt-1']);
    expect(all.map((auth) => auth.oauth2?.accessToken)).toEqual(Array(5).fill('at-2'));
  });

  it('never sends a replaced refresh token again for a caller that still holds it', async () => {
    const idp = rotatingIdp({ expiresIn: 30 });
    transport.mockImplementation(idp.execute);
    const held = expiringLogin('rt-1');
    for (const token of ['at-2', 'at-3', 'at-4']) {
      expect((await refreshOAuth2Auth(held)).oauth2?.accessToken).toBe(token);
    }
    expect(idp.tokenRequests).toEqual(['rt-1', 'rt-2', 'rt-3']);
  });

  it('uses the newest token without a request while it is still good', async () => {
    const idp = rotatingIdp();
    transport.mockImplementation(idp.execute);
    await refreshOAuth2Auth(expiringLogin('rt-1'));
    useRequestStore.setState({ tabs: [tab('late', expiringLogin('rt-1'))] });
    expect((await refreshOAuth2Auth(expiringLogin('rt-1'))).oauth2?.accessToken).toBe('at-2');
    expect(idp.tokenRequests).toEqual(['rt-1']);
    expect(tabAuth('late')?.refreshToken).toEqual(inline('rt-2'));
  });

  it('lets a cancelled send go, and still saves the token its refresh brings', async () => {
    const idp = rotatingIdp({ delayMs: 10 });
    transport.mockImplementation(idp.execute);
    useCollectionStore.setState({
      collections: [collectionOf(expiringLogin('rt-1'), httpRequest('r'))],
    });
    const controller = new AbortController();
    const pending = refreshOAuth2Auth(expiringLogin('rt-1'), {
      requestId: 'r',
      signal: controller.signal,
    });
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(transport.mock.calls[0]?.[1]).toEqual({}); // the token request has no signal
    await vi.waitFor(() =>
      expect(collection()?.auth?.oauth2?.refreshToken).toEqual(inline('rt-2'))
    );
    await expect(
      refreshOAuth2Auth(expiringLogin('rt-1'), { signal: controller.signal })
    ).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('asks again after a refresh that failed', async () => {
    transport.mockRejectedValueOnce(new Error('offline'));
    transport.mockResolvedValue(answer({ access_token: 'new' }));
    await expect(refreshOAuth2Auth(expiringLogin('rt-1'))).rejects.toThrow('offline');
    expect((await refreshOAuth2Auth(expiringLogin('rt-1'))).oauth2?.accessToken).toBe('new');
  });
});

describe('where a refreshed token is saved', () => {
  const refresh = (auth: AuthConfig, home = {}) => {
    transport.mockImplementation(rotatingIdp().execute);
    return refreshOAuth2Auth(auth, home);
  };

  it('goes to every copy of the login: collection, folder, requests, tabs, WebSocket', async () => {
    const login = () => expiringLogin('rt-1');
    const col = collectionOf(login(), httpRequest('own', login()), httpRequest('child'));
    col.items.push({
      id: 'folder',
      name: 'F',
      type: 'folder',
      auth: login(),
      items: [
        { id: 'item-deep', name: 'Deep', type: 'request', request: httpRequest('deep', login()) },
      ],
    });
    useCollectionStore.setState({ collections: [col] });
    useRequestStore.setState({
      tabs: [
        tab('saved', login(), { savedRequestId: 'item-own' }),
        tab('scratch', login()),
        tab('other', expiringLogin('another login')),
      ],
      closedTabs: [tab('closed', login()), tab('plain', { type: 'none' })],
    });
    const socket = useWebSocketStore.getState().createConnection('wss://a.test');
    useWebSocketStore.getState().setAuth(socket, login());

    await refresh(login(), { requestId: 'child' });

    const saved = collection();
    const folder = saved?.items.find((item) => item.id === 'folder');
    const own = (id: string) =>
      saved?.items.find((item) => item.id === id)?.request as { auth: AuthConfig };
    const deep = folder?.items?.[0]?.request as { auth: AuthConfig };
    const state = useRequestStore.getState();
    for (const auth of [
      saved?.auth,
      folder?.auth,
      own('item-own').auth,
      deep.auth,
      state.tabs[0]?.request.auth,
      state.tabs[1]?.request.auth,
      state.closedTabs[0]?.request.auth,
      useWebSocketStore.getState().connections[socket]?.auth,
    ]) {
      expect(auth?.oauth2).toMatchObject({
        accessToken: inline('at-2'),
        refreshToken: inline('rt-2'),
      });
    }
    // An inherited login is never written onto the request.
    expect(own('item-child').auth).toEqual({ type: 'none' });
    expect(state.tabs[2]?.request.auth.oauth2?.refreshToken).toBe('another login');
    // The saved request got the token too, so only the unsaved tab has something to save.
    expect(state.tabs.map((t) => t.isDirty)).toEqual([false, true, false]);
  });

  it('replaces a variable only where the send took the login from', async () => {
    const templated = () => expiringLogin('{{rt}}', { clientId: '{{id}}' });
    const login = templated();
    useCollectionStore.setState({
      collections: [
        collectionOf(login, httpRequest('child')),
        { ...collectionOf(templated(), httpRequest('elsewhere')), id: 'col-2' },
      ],
    });
    await refresh(expiringLogin('rt-1'), { requestId: 'child', storedAuth: login });
    const [home, other] = useCollectionStore.getState().collections;
    expect(home?.auth?.oauth2).toMatchObject({
      accessToken: inline('at-2'),
      refreshToken: inline('rt-2'),
      clientId: '{{id}}',
    });
    expect(other?.auth?.oauth2).toMatchObject({
      accessToken: 'at-0',
      refreshToken: '{{rt}}',
    });
  });

  it('keeps the variable while the server keeps the refresh token', async () => {
    transport.mockResolvedValue(answer({ access_token: 'new', expires_in: 3600 }));
    const auth = expiringLogin('{{rt}}');
    useRequestStore.setState({ tabs: [tab('a', auth)] });
    const home = { requestId: 'req-a', storedAuth: auth };
    await refreshOAuth2Auth(expiringLogin('rt-1'), home);
    expect(tabAuth('a')).toMatchObject({ accessToken: inline('new'), refreshToken: '{{rt}}' });
    const saved = useRequestStore.getState().tabs;
    await refreshOAuth2Auth(expiringLogin('rt-1'), home);
    expect(useRequestStore.getState().tabs).toBe(saved);
  });

  describe('when the request and what is above it hold different logins', () => {
    const user = () => expiringLogin('{{rt}}');
    const admin = () => expiringLogin('{{admin_rt}}');
    const savedAuth = () => (collection()?.items[0]?.request as { auth: AuthConfig }).auth.oauth2;

    it('leaves the login above alone after a send with the request’s own', async () => {
      const own = admin();
      useCollectionStore.setState({ collections: [collectionOf(user(), httpRequest('r', own))] });
      await refresh(expiringLogin('rt-1'), { requestId: 'r', storedAuth: own });
      expect(savedAuth()?.refreshToken).toEqual(inline('rt-2'));
      expect(collection()?.auth).toEqual({ ...user(), oauth2: expect.anything() });
      expect(collection()?.auth?.oauth2).toMatchObject({
        accessToken: 'at-0',
        refreshToken: '{{rt}}',
      });
    });

    it('leaves it alone also when both are written the same', async () => {
      const own = user();
      useCollectionStore.setState({ collections: [collectionOf(user(), httpRequest('r', own))] });
      await refresh(expiringLogin('rt-1'), { requestId: 'r', storedAuth: own });
      expect(savedAuth()?.refreshToken).toEqual(inline('rt-2'));
      expect(collection()?.auth?.oauth2?.refreshToken).toBe('{{rt}}');
    });

    it('keeps the login of an unsaved change in the tab', async () => {
      useCollectionStore.setState({
        collections: [collectionOf(user(), httpRequest('r', user()))],
      });
      const changed = tab('a', admin(), { savedRequestId: 'item-r' });
      changed.request.id = 'r';
      useRequestStore.setState({ tabs: [changed] });
      await refresh(expiringLogin('rt-1'), { requestId: 'r', storedAuth: changed.request.auth });
      expect(tabAuth('a')?.refreshToken).toEqual(inline('rt-2'));
      expect(savedAuth()?.refreshToken).toBe('{{rt}}');
      expect(collection()?.auth?.oauth2?.refreshToken).toBe('{{rt}}');
    });

    it('leaves an open tab’s own login alone when a run sends the saved request', async () => {
      const above = user();
      useCollectionStore.setState({ collections: [collectionOf(above, httpRequest('r'))] });
      const changed = tab('a', admin());
      changed.request.id = 'r';
      useRequestStore.setState({ tabs: [changed] });
      await refresh(expiringLogin('rt-1'), { requestId: 'r', storedAuth: above });
      expect(collection()?.auth?.oauth2?.refreshToken).toEqual(inline('rt-2'));
      expect(tabAuth('a')?.refreshToken).toBe('{{admin_rt}}');
    });
  });

  it('saves a second renewal of a long run, which still holds the variable', async () => {
    const idp = rotatingIdp({ expiresIn: 30 });
    transport.mockImplementation(idp.execute);
    const held = expiringLogin('{{rt}}', { clientId: '{{id}}', scope: '{{scope}}' });
    useCollectionStore.setState({ collections: [collectionOf({ ...held }, httpRequest('r'))] });
    for (const token of ['2', '3']) {
      const sent = expiringLogin('rt-1', { scope: 'read' });
      await refreshOAuth2Auth(sent, { requestId: 'r', storedAuth: held });
      expect(collection()?.auth?.oauth2).toMatchObject({
        accessToken: inline(`at-${token}`),
        refreshToken: inline(`rt-${token}`),
        clientId: '{{id}}',
      });
    }
  });

  it('gives a copy whose client is a variable the refresh token, not the access token', async () => {
    const stored = expiringLogin('rt-1', { clientId: '{{id}}' });
    useRequestStore.setState({ tabs: [tab('a', stored), tab('b', { ...stored })] });
    await refresh(expiringLogin('rt-1'), { requestId: 'req-a', storedAuth: stored });
    expect(tabAuth('a')).toMatchObject({ accessToken: inline('at-2') });
    expect(tabAuth('b')).toMatchObject({ accessToken: 'at-0', refreshToken: inline('rt-2') });
  });

  it('leaves a login with the same refresh token at another endpoint or client alone', async () => {
    const strangers = [
      expiringLogin('rt-1', { tokenUrl: 'https://other.test/token' }),
      expiringLogin('rt-1', { clientId: 'someone-else' }),
    ];
    useRequestStore.setState({ tabs: strangers.map((auth, i) => tab(`${i}`, auth)) });
    await refresh(expiringLogin('rt-1'));
    expect(useRequestStore.getState().tabs.map((t) => t.request.auth)).toEqual(strangers);
  });
});

describe('one refresh token for several scopes', () => {
  const graph = () => expiringLogin('rt-1', { scope: 'graph/.default offline_access' });
  const arm = () => expiringLogin('rt-1', { scope: 'arm/.default', accessToken: 'arm-0' });

  it('never hands the access token of one scope to another', async () => {
    const idp = rotatingIdp();
    transport.mockImplementation(idp.execute);
    useRequestStore.setState({ tabs: [tab('graph', graph()), tab('arm', arm())] });

    await refreshOAuth2Auth(graph(), { requestId: 'req-graph' });
    expect(tabAuth('graph')).toMatchObject({ accessToken: inline('at-2') });
    // Its next refresh needs the replaced refresh token; its access token is its own.
    expect(tabAuth('arm')).toMatchObject({ accessToken: 'arm-0', refreshToken: inline('rt-2') });

    const sent = await refreshOAuth2Auth(arm(), { requestId: 'req-arm' });
    expect(sent.oauth2).toMatchObject({ accessToken: 'at-3', refreshToken: 'rt-3' });
    expect(tabAuth('arm')).toMatchObject({ accessToken: inline('at-3') });
    expect(tabAuth('graph')).toMatchObject({
      accessToken: inline('at-2'),
      refreshToken: inline('rt-3'),
    });
    // The same scope in another order is the same token.
    const reordered = expiringLogin('rt-1', { scope: 'offline_access  graph/.default' });
    expect((await refreshOAuth2Auth(reordered)).oauth2?.accessToken).toBe('at-2');
    expect(idp.tokenRequests).toEqual(['rt-1', 'rt-2']);
  });

  it('refreshes them in turn when they are asked for at once', async () => {
    const idp = rotatingIdp({ delayMs: 10 });
    transport.mockImplementation(idp.execute);
    const all = await Promise.all([graph(), arm(), arm()].map((auth) => refreshOAuth2Auth(auth)));
    expect(idp.tokenRequests).toEqual(['rt-1', 'rt-2']);
    expect(all.map((auth) => auth.oauth2?.accessToken)).toEqual(['at-2', 'at-3', 'at-3']);
  });

  it('goes on with its own when the other one fails', async () => {
    transport.mockRejectedValueOnce(new Error('offline'));
    transport.mockResolvedValue(answer({ access_token: 'new' }));
    const [first, second] = await Promise.allSettled([
      refreshOAuth2Auth(graph()),
      refreshOAuth2Auth(arm()),
    ]);
    expect(first.status).toBe('rejected');
    expect(second).toMatchObject({ value: { oauth2: { accessToken: 'new' } } });
  });
});

describe('refreshForSend', () => {
  it('goes on with the existing token and says why', async () => {
    transport.mockResolvedValue(answer('<html>down</html>', 503));
    const auth = expiringLogin('rt-1');
    await expect(refreshForSend(auth)).resolves.toEqual({
      auth,
      warning:
        'OAuth2 token refresh failed (Token endpoint answered 503); sending with the existing token.',
    });
    transport.mockRejectedValue('odd');
    expect((await refreshForSend(auth)).warning).toContain('unknown error');
  });

  it('sends nothing after a token that holds a variable reference', async () => {
    transport.mockResolvedValue(answer({ access_token: '{{secret}}' }));
    await expect(refreshForSend(expiringLogin('rt-1'))).rejects.toThrow('variable reference');
  });
});
