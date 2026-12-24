import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { useCollectionStore } from '@/store/useCollectionStore';
import type { Collection, CollectionItem, HttpRequest } from '@/types';
import { InheritedAuthHint } from '../InheritedAuthHint';

const request: HttpRequest = {
  id: 'r1',
  name: 'R',
  type: 'http',
  method: 'GET',
  url: 'https://x',
  headers: [],
  params: [],
  body: { type: 'none' },
  auth: { type: 'none' },
};

function seed(extra: Record<string, unknown>) {
  const collection: Collection = {
    id: 'c',
    name: 'Col',
    auth: { type: 'bearer', bearer: { token: 't' } },
    items: [{ id: 'i1', name: 'R', type: 'request', request, ...extra } as CollectionItem],
  };
  useCollectionStore.setState({ collections: [collection], activeCollectionId: null });
}

describe('InheritedAuthHint (#1232)', () => {
  beforeEach(() => {
    useCollectionStore.setState({ collections: [], activeCollectionId: null });
  });

  it('shows the inherited auth for a plain inheriting request', () => {
    seed({});
    render(<InheritedAuthHint request={request} />);
    expect(screen.getByText(/Inherits/)).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('shows the block reason instead of "Inherits" for an unsupported auth', () => {
    seed({ _postman: { auth: { type: 'hawk' } } });
    render(<InheritedAuthHint request={request} />);
    expect(screen.getByRole('alert').textContent).toMatch(/^Not sent: Postman auth type "hawk"/);
    expect(screen.queryByText(/Inherits/)).toBeNull();
  });

  it('says a "No Auth" request goes out without the auth above it', () => {
    seed({ _postman: { noauth: true } });
    const { container, rerender } = render(<InheritedAuthHint request={request} />);
    expect(container.textContent).toBe(
      'Sent with no auth. It does not inherit the Bearer auth of “Col”.'
    );
    expect(screen.queryByRole('alert')).toBeNull();
    // The choice in the tab wins over the import.
    rerender(<InheritedAuthHint request={{ ...request, auth: { type: 'none', inherit: true } }} />);
    expect(container.textContent).toMatch(/^Inherits Bearer/);
  });

  it('names the "No Auth" folder that keeps the auth above it away', () => {
    seed({});
    const [collection] = useCollectionStore.getState().collections;
    const folder = {
      id: 'f',
      name: 'Public',
      type: 'folder',
      auth: { type: 'none', inherit: false },
      items: collection?.items,
    } as CollectionItem;
    useCollectionStore.setState({
      collections: [{ ...collection, items: [folder] } as Collection],
    });
    const { container, rerender } = render(<InheritedAuthHint request={request} />);
    expect(container.textContent).toMatch(
      /^Sent with no auth: the folder “Public” is set to No Auth/
    );
    rerender(
      <InheritedAuthHint request={{ ...request, auth: { type: 'none', inherit: false } }} />
    );
    expect(container.textContent).toBe('');
  });

  it('renders nothing once the request has its own auth', () => {
    seed({ _postman: { noauth: true } });
    const { container } = render(
      <InheritedAuthHint
        request={{ ...request, auth: { type: 'basic', basic: { username: 'u', password: 'p' } } }}
      />
    );
    expect(container.textContent).toBe('');
  });
});
