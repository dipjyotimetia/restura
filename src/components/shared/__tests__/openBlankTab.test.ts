import { beforeEach, describe, expect, it } from 'vitest';
import { ECHO_GRAPHQL_QUERY, ECHO_URLS } from '@/lib/shared/echo-defaults';
import { useRequestStore } from '@/store/useRequestStore';
import { openBlankTab } from '../lib/openBlankTab';
import { tabDisplayName } from '../lib/tabStrip';

describe('openBlankTab', () => {
  beforeEach(() => useRequestStore.setState({ tabs: [], activeTabId: null }));

  it.each(['http', 'graphql', 'grpc', 'websocket', 'mcp'] as const)(
    'opens a clean %s tab',
    (mode) => {
      const id = openBlankTab(mode);
      const tab = useRequestStore.getState().tabs.find((t) => t.id === id);
      expect(tab?.isDirty).toBeFalsy();
      expect(tab && tabDisplayName(tab)).toMatch(/^New (\w+ )?request$/);
    }
  );

  it('opens a GraphQL tab with a query the echo server answers', () => {
    const id = openBlankTab('graphql');
    const request = useRequestStore.getState().tabs.find((t) => t.id === id)?.request;
    expect(request).toMatchObject({
      url: ECHO_URLS.graphql,
      body: { type: 'graphql', raw: ECHO_GRAPHQL_QUERY },
    });
  });
});
