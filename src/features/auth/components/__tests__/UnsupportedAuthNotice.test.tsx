import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { useCollectionStore } from '@/store/useCollectionStore';
import type { AuthConfig } from '@/types';
import { UnsupportedAuthNotice } from '../UnsupportedAuthNotice';

/** Per-protocol unsupported-auth notice, read from the shared auth capability table (#894). */
const wsse = { type: 'wsse', wsse: { username: 'u', password: 'p' } } as AuthConfig;

afterEach(() => useCollectionStore.setState({ collections: [] }));

describe('UnsupportedAuthNotice', () => {
  it.each([
    ['sse', /can't be applied to SSE/],
    ['websocket', /can't be applied to WebSocket/],
  ] as const)('warns on %s for its own sign-at-wire auth', (protocol, text) => {
    render(<UnsupportedAuthNotice protocol={protocol} request={{ id: 'r', auth: wsse }} />);
    expect(screen.getByTestId(`${protocol}-auth-unsupported-warning`)).toHaveTextContent(text);
  });

  it('says nothing where the protocol applies the type', () => {
    const { container } = render(
      <>
        <UnsupportedAuthNotice protocol="grpc" request={{ id: 'r', auth: wsse }} />
        <UnsupportedAuthNotice protocol="http" request={{ id: 'r', auth: wsse }} />
        <UnsupportedAuthNotice
          protocol="websocket"
          request={{ id: 'r', auth: { type: 'bearer', bearer: { token: 't' } } }}
        />
      </>
    );
    expect(container).toBeEmptyDOMElement();
  });

  it('names the folder when the inherited auth is the problem', () => {
    useCollectionStore.setState({
      collections: [
        {
          id: 'c',
          name: 'Shop',
          items: [
            {
              id: 'f',
              name: 'Legacy',
              type: 'folder',
              auth: wsse,
              items: [
                {
                  id: 'ws-item',
                  name: 'Feed',
                  type: 'request',
                  request: {
                    id: 'ws-req',
                    name: 'Feed',
                    type: 'websocket',
                    url: 'wss://x',
                    protocols: [],
                    headers: [],
                    message: { body: '', format: 'text' },
                    templates: [],
                  },
                },
              ],
            },
          ],
        },
      ],
    } as never);
    render(
      <UnsupportedAuthNotice
        protocol="websocket"
        request={{ id: 'ws-req', auth: { type: 'none' } }}
      />
    );
    expect(screen.getByTestId('websocket-auth-unsupported-warning')).toHaveTextContent(
      /^Inherited from Legacy: WSSE auth/
    );
  });
});
