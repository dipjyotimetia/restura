/// <reference types="chrome" />
/** The browser extension's plain modules; its pages and worker are covered by `e2e/extension-capture.spec.ts`. */
import type { CapturedExchange, CaptureSession } from '@shared/capture/types';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  parsePairingCode,
  sendToDesktop,
  toBridgeSession,
} from '../extension/chrome/src/lib/bridge-client';
import { filterExchanges } from '../extension/chrome/src/lib/request-filter';

const exchange = (over: Partial<CapturedExchange>): CapturedExchange => ({
  id: '1',
  protocol: 'rest',
  method: 'GET',
  url: 'https://a.test/users',
  startedAt: 0,
  request: { headers: [] },
  ...over,
});

const session: CaptureSession = {
  id: 's',
  createdAt: 0,
  exchanges: [
    exchange({ response: { status: 200, headers: [], body: { text: 'big' } }, frames: [] }),
  ],
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('parsePairingCode', () => {
  const token = 'a'.repeat(43);

  it('accepts a real port and rejects one that cannot exist', () => {
    expect(parsePairingCode(` 51234:${token} `)).toEqual({ port: 51234, token });
    expect(parsePairingCode(`99999:${token}`)).toBeNull();
    expect(parsePairingCode(`00:${token}`)).toBeNull();
    expect(parsePairingCode('51234:short')).toBeNull();
  });
});

describe('filterExchanges', () => {
  const all = [
    exchange({ id: 'api', resourceType: 'fetch' }),
    exchange({ id: 'img', url: 'https://a.test/logo.png', resourceType: 'image' }),
    exchange({ id: 'gql', protocol: 'graphql', resourceType: 'ping' }),
    exchange({ id: 'untyped' }),
  ];
  const ids = (filter: Partial<Parameters<typeof filterExchanges>[1]>) =>
    filterExchanges(all, { url: '', protocol: 'all', hideAssets: false, ...filter }).map(
      (e) => e.id
    );

  it('hides page assets only, and only when asked', () => {
    expect(ids({ hideAssets: true })).toEqual(['api', 'gql', 'untyped']);
    expect(ids({})).toHaveLength(4);
  });

  it('matches the URL in any case, and the protocol', () => {
    expect(ids({ url: ' LOGO ' })).toEqual(['img']);
    expect(ids({ protocol: 'graphql' })).toEqual(['gql']);
  });
});

describe('sendToDesktop', () => {
  const stub = (pairing: unknown, fetchImpl: () => Promise<unknown>) => {
    const get = async () => ({ 'restura:bridge:pairing': pairing });
    vi.stubGlobal('chrome', { storage: { local: { get } } });
    const fetchMock = vi.fn(fetchImpl);
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  };
  const pairing = { port: 5, token: 't' };

  it('sends the requests without their responses', async () => {
    const fetchMock = stub(pairing, async () => ({ ok: true }));
    await sendToDesktop(session);
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, { body: string }];
    expect(JSON.parse(init.body).session).toEqual(toBridgeSession(session));
    expect(init.body).not.toContain('big');
  });

  it('says what to do when the desktop app does not take it', async () => {
    stub(undefined, async () => ({ ok: true }));
    await expect(sendToDesktop(session)).rejects.toThrow('Not paired');
    stub(pairing, async () => Promise.reject(new TypeError('Failed to fetch')));
    await expect(sendToDesktop(session)).rejects.toThrow(
      'No answer from Restura desktop on port 5'
    );
    stub(pairing, async () => ({ ok: false, status: 401 }));
    await expect(sendToDesktop(session)).rejects.toThrow('out of date');
    stub(pairing, async () => ({ ok: false, status: 422 }));
    await expect(sendToDesktop(session)).rejects.toThrow('422');
  });
});
