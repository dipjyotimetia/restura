import { describe, expect, it } from 'vitest';
import type { Collection, CollectionItem } from '../../types';
import { stripForDuplicate, updateItem } from '../tree-edit';
import {
  describePostmanAuthBlock,
  hasUnsupportedPostmanAuth,
  nextPostmanAuthGuard,
  postmanAuthBlock,
  postmanBlockedReason,
  postmanBlockedReasonFor,
} from './auth-guard';
import { importPostmanCollection } from './index';

const V21 = 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json';
const BEARER = { type: 'bearer', bearer: { token: 't' } } as const;

const reqItem = (name: string, extra: Record<string, unknown> = {}): CollectionItem =>
  ({
    id: name,
    name,
    type: 'request',
    request: {
      id: `r-${name}`,
      name,
      type: 'http',
      method: 'GET',
      url: 'https://x',
      headers: [],
      params: [],
      body: { type: 'none' },
      auth: { type: 'none' },
    },
    ...extra,
  }) as CollectionItem;

describe('postmanAuthBlock', () => {
  it('a request with its own configured auth is never blocked', () => {
    const item = reqItem('a', { _postman: { noauth: true } });
    expect(postmanAuthBlock(item, { configured: { owner: 'C' } }, BEARER)).toBeUndefined();
    expect(
      postmanBlockedReason(item, { unsupported: { type: 'hawk', owner: 'F' } }, 'X', BEARER)
    ).toBeUndefined();
  });

  it('own unsupported auth, inherited unsupported, own and inherited noauth', () => {
    expect(postmanAuthBlock(reqItem('a', { _postman: { auth: { type: 'jwt' } } }), {})).toEqual({
      kind: 'unsupported',
      type: 'jwt',
    });
    expect(postmanAuthBlock(reqItem('a'), { unsupported: { type: 'hawk', owner: 'F' } })).toEqual({
      kind: 'unsupported',
      type: 'hawk',
      owner: 'F',
    });
    expect(
      postmanAuthBlock(reqItem('a', { _postman: { noauth: true } }), { configured: { owner: 'C' } })
    ).toEqual({ kind: 'noauth', source: 'C' });
    expect(
      postmanAuthBlock(reqItem('a'), { noauth: { owner: 'NF' }, configured: { owner: 'C' } })
    ).toEqual({ kind: 'noauth', source: 'C', owner: 'NF' });
  });

  it('a WebSocket item with bag-only Postman auth (imported before #894) is refused', () => {
    const bag = { _postman: { auth: { type: 'bearer' }, authBagOnly: true } };
    const ws = (extra: Record<string, unknown>) =>
      ({
        id: 'w',
        name: 'w',
        type: 'request',
        request: { id: 'r-w', name: 'w', type: 'websocket', url: 'wss://x', headers: [] },
        ...extra,
      }) as unknown as CollectionItem;
    expect(postmanAuthBlock(ws(bag), { configured: { owner: 'F' } })).toEqual({
      kind: 'unsupported',
      type: 'bearer',
    });
    // Its own typed auth wins; other kinds' bag-only auth (broker presets) stays ignored.
    expect(postmanAuthBlock(ws(bag), {}, BEARER)).toBeUndefined();
    expect(postmanAuthBlock(reqItem('a', bag), {})).toBeUndefined();
  });

  it('an OpenCollection WebSocket item whose auth is only in its _oc bag is refused', () => {
    const ws = (auth: unknown) =>
      ({
        id: 'w',
        name: 'w',
        type: 'request',
        request: { id: 'r-w', name: 'w', type: 'websocket', url: 'wss://x', headers: [] },
        _oc: { websocket: { url: 'wss://x', auth } },
      }) as unknown as CollectionItem;
    const block = postmanAuthBlock(ws({ type: 'bearer', token: 't' }), {});
    expect(block).toEqual({ kind: 'unsupported', type: 'opencollection:bearer' });
    expect(describePostmanAuthBlock(block as NonNullable<typeof block>, 'X')).toMatch(
      /OpenCollection auth type "bearer"/
    );
    expect(postmanAuthBlock(ws('inherit'), {})).toBeUndefined();
    expect(postmanAuthBlock(ws({ type: 'inherit' }), {})).toBeUndefined();
  });

  it('keeps the OpenCollection WebSocket refusal through an edit and a duplicate', () => {
    const item = {
      id: 'w',
      name: 'w',
      type: 'request',
      request: { id: 'r-w', name: 'w', type: 'websocket', url: 'wss://x', headers: [] },
      _oc: { websocket: { url: 'wss://x', auth: { type: 'bearer', token: 't' } } },
    } as unknown as CollectionItem;
    const col = { id: 'c', name: 'c', items: [item] } as unknown as Collection;
    const edited = updateItem(col, 'w', { name: 'renamed' }).items[0] as CollectionItem;
    expect(hasUnsupportedPostmanAuth(edited)).toBe('opencollection:bearer');
    expect(JSON.stringify(edited)).not.toContain('"t"');
    const copy = stripForDuplicate(structuredClone(item));
    expect(hasUnsupportedPostmanAuth(copy)).toBe('opencollection:bearer');
    // Setting its own auth lifts the refusal, and the marker goes with the bag.
    const authed = updateItem(col, 'w', {
      request: { ...(item.request as object), auth: BEARER },
    } as Partial<CollectionItem>).items[0] as CollectionItem;
    expect(hasUnsupportedPostmanAuth(authed)).toBeUndefined();
  });

  it('a WebSocket item whose bag-only Postman auth is inherit or noauth inherits', () => {
    for (const type of ['inherit', 'noauth']) {
      const ws = {
        id: 'w',
        name: 'w',
        type: 'request',
        request: { id: 'r-w', name: 'w', type: 'websocket', url: 'wss://x', headers: [] },
        _postman: { auth: { type }, authBagOnly: true },
      } as unknown as CollectionItem;
      expect(postmanAuthBlock(ws, { configured: { owner: 'F' } })).toBeUndefined();
    }
  });

  it('noauth with nothing configured above, or a plain inheriting request, is sendable', () => {
    expect(postmanAuthBlock(reqItem('a', { _postman: { noauth: true } }), {})).toBeUndefined();
    expect(postmanAuthBlock(reqItem('a'), { noauth: { owner: 'NF' } })).toBeUndefined();
    expect(postmanAuthBlock(reqItem('a'), { configured: { owner: 'C' } })).toBeUndefined();
  });

  it('describes both kinds with the sender named', () => {
    expect(describePostmanAuthBlock({ kind: 'unsupported', type: 'hawk' }, 'the CLI')).toBe(
      'not sent: Postman auth type "hawk" is not supported by Restura (imported as no auth); ' +
        'the CLI will not send it unauthenticated. Configure a supported auth or exclude the request.'
    );
    expect(
      describePostmanAuthBlock({ kind: 'noauth', source: 'C', owner: 'NF' }, 'Restura')
    ).toMatch(
      /^not sent: Postman auth is "No Auth" \(inherited from "NF"\).*"C".*Restura will not/
    );
  });
});

describe('nextPostmanAuthGuard', () => {
  it('a configured container resets the cut; an unsupported / noauth one keeps the configured source', () => {
    const configured = nextPostmanAuthGuard({}, {
      auth: BEARER,
      name: 'C',
    } as unknown as Collection);
    expect(configured).toEqual({ configured: { owner: 'C' } });
    const folder = (extra: Record<string, unknown>) =>
      ({ id: 'f', name: 'F', type: 'folder', items: [], ...extra }) as CollectionItem;
    expect(
      nextPostmanAuthGuard(configured, folder({ _postman: { auth: { type: 'hawk' } } }))
    ).toEqual({ unsupported: { type: 'hawk', owner: 'F' }, configured: { owner: 'C' } });
    expect(nextPostmanAuthGuard(configured, folder({ _postman: { noauth: true } }))).toEqual({
      noauth: { owner: 'F' },
      configured: { owner: 'C' },
    });
    expect(nextPostmanAuthGuard({}, folder({ _postman: { noauth: true } }))).toEqual({
      noauth: { owner: 'F' },
    });
    expect(nextPostmanAuthGuard(configured, folder({}))).toBe(configured);
  });
});

describe('postmanBlockedReasonFor', () => {
  it('walks folders to the request and returns undefined for unknown ids', () => {
    const { collection } = importPostmanCollection({
      info: { name: 'C', schema: V21 },
      auth: { type: 'bearer', bearer: [{ key: 'token', value: 't' }] },
      item: [
        { name: 'Plain', item: [{ name: 'Inner', request: 'https://x/i' }] },
        { name: 'NF', auth: { type: 'noauth' }, item: [{ name: 'Child', request: 'https://x/c' }] },
      ],
    });
    const id = (folder: number) => collection.items[folder]?.items?.[0]?.request?.id ?? '';
    expect(postmanBlockedReasonFor(collection, id(0), 'Restura')).toBeUndefined();
    expect(postmanBlockedReasonFor(collection, id(1), 'Restura')).toMatch(/inherited from "NF"/);
    expect(postmanBlockedReasonFor(collection, id(1), 'Restura', BEARER)).toBeUndefined();
    expect(postmanBlockedReasonFor(collection, 'missing', 'Restura')).toBeUndefined();
  });

  it('v3 multi-entry auth whose first set is noauth is marked too', () => {
    const { collection } = importPostmanCollection({
      $kind: 'collection',
      name: 'V3',
      auth: { type: 'bearer', credentials: [{ key: 'token', value: 't' }] },
      items: [
        {
          $kind: 'http-request',
          name: 'Multi',
          method: 'GET',
          url: 'https://x/m',
          auth: [{ type: 'noauth' }, { type: 'basic', credentials: [] }],
        },
      ],
    });
    const item = collection.items[0] as CollectionItem & { _postman?: { noauth?: true } };
    expect(item._postman?.noauth).toBe(true);
    expect(postmanBlockedReasonFor(collection, item.request?.id ?? '', 'Restura')).toMatch(
      /No Auth/
    );
  });
});

describe('refusal wording names the tool the collection came from', () => {
  it('says Hoppscotch / Bruno instead of Postman for importer-set markers', () => {
    expect(
      describePostmanAuthBlock({ kind: 'unsupported', type: 'bruno:akamai-edgegrid' }, 'Restura')
    ).toMatch(/^not sent: Bruno auth type "akamai-edgegrid"/);
    const noauth = describePostmanAuthBlock(
      { kind: 'noauth', source: 'API', origin: 'hoppscotch' },
      'Restura'
    );
    expect(noauth).toMatch(/^not sent: Hoppscotch auth is "No Auth"/);
    expect(noauth).toContain('a credential Hoppscotch would not send');
    expect(noauth).not.toContain('Postman');
  });

  it('keeps the Postman wording for Postman markers', () => {
    expect(describePostmanAuthBlock({ kind: 'unsupported', type: 'hawk' }, 'Restura')).toMatch(
      /^not sent: Postman auth type "hawk"/
    );
  });
});
