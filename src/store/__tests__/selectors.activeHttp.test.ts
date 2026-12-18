import { beforeEach, describe, expect, it } from 'vitest';
import { setActiveHttpUrl } from '@/features/http/lib/setActiveHttpUrl';
import { assertResolvedUrlHost } from '@/features/http/lib/unresolvedHost';
import type { HttpRequest, Request } from '@/types';
import { createTabFromRequest } from '../lib/tabs';
import { readActiveHttpRequest, readPristineHttpTabId } from '../selectors';
import { defaultRequestForType, useRequestStore } from '../useRequestStore';

function openOnly(request: Request, patch: Record<string, unknown> = {}) {
  const tab = { ...createTabFromRequest(request), ...patch };
  useRequestStore.setState({ tabs: [tab], activeTabId: tab.id });
  return tab.id;
}

const http = () => defaultRequestForType('http') as HttpRequest;

describe('active HTTP tab helpers', () => {
  beforeEach(() => {
    useRequestStore.setState({ tabs: [], activeTabId: null });
  });

  it('reads nothing without an active HTTP tab', () => {
    expect(readActiveHttpRequest()).toBeNull();
    expect(readPristineHttpTabId()).toBeNull();
    expect(setActiveHttpUrl('https://example.com')).toBe(false);
    openOnly(defaultRequestForType('sse'));
    expect(readActiveHttpRequest()).toBeNull();
    expect(readPristineHttpTabId()).toBeNull();
  });

  it('treats only an untouched default HTTP tab as pristine', () => {
    const id = openOnly(http());
    expect(readPristineHttpTabId()).toBe(id);
    openOnly({ ...http(), url: '' });
    expect(readPristineHttpTabId()).not.toBeNull();
    // Opened from history or a share link: a real URL under the default name.
    openOnly({ ...http(), url: 'https://api.example.com/users' });
    expect(readPristineHttpTabId()).toBeNull();
    openOnly(http(), { isDirty: true });
    expect(readPristineHttpTabId()).toBeNull();
    openOnly(http(), { savedRequestId: 'saved-1' });
    expect(readPristineHttpTabId()).toBeNull();
    openOnly(http(), { modeOverride: 'graphql' });
    expect(readPristineHttpTabId()).toBeNull();
  });

  it('sets the URL with its query split into Params', () => {
    openOnly(http());
    expect(setActiveHttpUrl('https://example.com/a?x=1', { method: 'POST' })).toBe(true);
    const request = readActiveHttpRequest();
    expect(request?.method).toBe('POST');
    expect(request?.params.map((p) => [p.key, p.value])).toEqual([['x', '1']]);
  });
});

describe('assertResolvedUrlHost', () => {
  it('throws for an unresolved host variable and spares handles and secrets', () => {
    expect(() => assertResolvedUrlHost('https://{{host}}/x', undefined)).toThrow(
      'Unresolved variable {{host}} in the URL'
    );
    expect(() => assertResolvedUrlHost('https://{{host}}/x', { host: 'secret' })).not.toThrow();
    expect(() => assertResolvedUrlHost('https://{{handle:abc}}/x', {})).not.toThrow();
    expect(() => assertResolvedUrlHost('https://example.com/{{path}}', undefined)).not.toThrow();
  });
});
