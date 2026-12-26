import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useCollectionStore } from '@/store/useCollectionStore';
import type { AppSettings, HttpRequest } from '@/types';

vi.mock('@/features/http/components/RequestBodyEditor', () => ({
  default: () => <div data-testid="body-editor" />,
  bodyEditorFills: () => false,
}));
vi.mock('@/features/scripts/components/ScriptsEditor', () => ({ default: () => null }));
vi.mock('@/features/http/components/RequestSettingsEditor', () => ({ default: () => null }));
vi.mock('@/features/auth/components/AuthConfig', () => ({ default: () => null }));

import { RequestBuilderTabs } from '../RequestBuilderTabs';

const base: HttpRequest = {
  id: 'req',
  name: 'R',
  type: 'http',
  method: 'POST',
  url: 'https://example.test',
  headers: [],
  params: [],
  body: { type: 'none' },
  auth: { type: 'none' },
};

const handlers = new Proxy({}, { get: () => vi.fn() }) as never;

function renderTabs(request: HttpRequest, activeTab: 'params' | 'body' = 'params') {
  return render(
    <RequestBuilderTabs
      request={request}
      activeTab={activeTab}
      onTabChange={vi.fn()}
      globalSettings={{} as AppSettings}
      counts={{ activeParams: 0, activeHeaders: 0 }}
      handlers={handlers}
    />
  );
}

const mark = (tab: string) => screen.getByRole('tab', { name: tab }).getAttribute('title');

afterEach(() => useCollectionStore.setState({ collections: [] }));

describe('RequestBuilderTabs marks (H7)', () => {
  it('marks nothing for a plain request', () => {
    renderTabs(base);
    for (const tab of ['Body', 'Auth', 'Scripts', 'Settings']) expect(mark(tab)).toBeNull();
  });

  it('marks Auth when the request inherits it from its collection', () => {
    useCollectionStore.setState({
      collections: [
        {
          id: 'c1',
          name: 'API',
          auth: { type: 'bearer', bearer: { token: 't' } },
          items: [{ id: base.id, name: 'R', type: 'request', request: base }],
        },
      ],
    });
    renderTabs(base);
    expect(mark('Auth')).toBe('Uses auth');
  });

  it('marks Scripts when a pre-request or test script is set', () => {
    const { unmount } = renderTabs({ ...base, preRequestScript: 'pm.x()', testScript: '  ' });
    expect(mark('Scripts')).toBe('Has scripts');
    unmount();
    renderTabs({ ...base, preRequestScript: '  ', testScript: 'b()' });
    expect(mark('Scripts')).toBe('Has scripts');
  });

  it('marks Settings when the request overrides the default settings', () => {
    renderTabs({
      ...base,
      settings: { timeout: 1000, followRedirects: true, maxRedirects: 5, verifySsl: true },
    });
    expect(mark('Settings')).toBe('Uses custom settings');
  });
});

describe('RequestBuilderTabs body Content-Type (H10)', () => {
  it('says nothing about the Content-Type the body type implies', () => {
    renderTabs({ ...base, body: { type: 'json', raw: '{}' } }, 'body');
    expect(screen.queryByTestId('body-content-type')).toBeNull();
  });

  it('shows a Content-Type header that replaces it', () => {
    renderTabs(
      {
        ...base,
        body: { type: 'json', raw: '{}' },
        headers: [
          { id: 'h0', key: 'content-type', value: 'text/old', enabled: false },
          { id: 'h1', key: 'Content-Type', value: 'application/vnd.api+json', enabled: true },
        ],
      },
      'body'
    );
    expect(screen.getByTestId('body-content-type')).toHaveTextContent(
      'Content-Type set by header: application/vnd.api+json'
    );
  });
});
