import { afterEach, describe, expect, it } from 'vitest';
import { useRequestStore } from '@/store/useRequestStore';
import type { AuthConfig } from '@/types';
import { bindRequestTokenTarget } from '../AuthTab';

const oauthAuth = (scope: string): AuthConfig => ({
  type: 'oauth2',
  oauth2: {
    grantType: 'client_credentials',
    clientId: `client-${scope}`,
    tokenUrl: `https://${scope}.example.com/token`,
    scope,
    accessToken: '',
  },
});

const tab = (id: string, requestId: string, auth: AuthConfig) => ({
  id,
  isDirty: false,
  request: {
    id: requestId,
    name: requestId,
    type: 'http',
    method: 'GET',
    url: `https://${requestId}.example.com`,
    headers: [],
    params: [],
    body: { type: 'none' },
    auth,
  },
});

const withToken = (current: AuthConfig): AuthConfig | null =>
  current.type === 'oauth2'
    ? { ...current, oauth2: { ...current.oauth2!, accessToken: 'issued' } }
    : null;

const authOfTab = (id: string) =>
  useRequestStore.getState().tabs.find((candidate) => candidate.id === id)?.request.auth;

afterEach(() => {
  useRequestStore.setState({ tabs: [], activeTabId: null });
});

describe('bindRequestTokenTarget', () => {
  it('writes the token to the tab the flow started on, not the active one', () => {
    useRequestStore.setState({
      tabs: [tab('tab-a', 'req-a', oauthAuth('a')), tab('tab-b', 'req-b', oauthAuth('b'))],
      activeTabId: 'tab-a',
    } as never);
    const write = bindRequestTokenTarget('req-a');
    useRequestStore.setState({ activeTabId: 'tab-b' });

    write?.(withToken);

    expect(authOfTab('tab-a')?.oauth2).toMatchObject({ scope: 'a', accessToken: 'issued' });
    expect(authOfTab('tab-b')).toEqual(oauthAuth('b'));
  });

  it("merges into the origin tab's auth as it is when the token arrives", () => {
    useRequestStore.setState({
      tabs: [tab('tab-a', 'req-a', oauthAuth('a'))],
      activeTabId: 'tab-a',
    } as never);
    const write = bindRequestTokenTarget('req-a');
    useRequestStore.getState().updateRequestForTab('tab-a', { auth: oauthAuth('edited') });

    write?.(withToken);

    expect(authOfTab('tab-a')?.oauth2).toMatchObject({ scope: 'edited', accessToken: 'issued' });
  });

  it('drops the token when the origin tab no longer uses OAuth 2.0 or was closed', () => {
    useRequestStore.setState({
      tabs: [tab('tab-a', 'req-a', oauthAuth('a')), tab('tab-b', 'req-b', oauthAuth('b'))],
      activeTabId: 'tab-a',
    } as never);
    const writeA = bindRequestTokenTarget('req-a');
    const writeB = bindRequestTokenTarget('req-b');
    useRequestStore.getState().updateRequestForTab('tab-a', { auth: { type: 'none' } });
    useRequestStore.setState((state) => ({
      tabs: state.tabs.filter((candidate) => candidate.id !== 'tab-b'),
    }));

    writeA?.(withToken);
    writeB?.(withToken);

    expect(authOfTab('tab-a')?.type).toBe('none');
    expect(authOfTab('tab-a')?.oauth2).toBeUndefined();
    expect(useRequestStore.getState().tabs).toHaveLength(1);
  });

  it('returns undefined when no tab holds the request', () => {
    expect(bindRequestTokenTarget('missing')).toBeUndefined();
  });
});
