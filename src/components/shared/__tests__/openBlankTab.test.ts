import { beforeEach, describe, expect, it } from 'vitest';
import { useRequestStore } from '@/store/useRequestStore';
import { openBlankTab } from '../lib/openBlankTab';
import { tabDisplayName } from '../lib/tabStrip';

describe('openBlankTab', () => {
  beforeEach(() => useRequestStore.setState({ tabs: [], activeTabId: null }));

  it.each(['http', 'graphql', 'grpc', 'websocket'] as const)('opens a clean %s tab', (mode) => {
    const id = openBlankTab(mode);
    const tab = useRequestStore.getState().tabs.find((t) => t.id === id);
    expect(tab?.isDirty).toBeFalsy();
    expect(tab && tabDisplayName(tab)).toMatch(/^New (\w+ )?request$/);
  });
});
