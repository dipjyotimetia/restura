import { describe, expect, it } from 'vitest';
import { findAuthPlacement } from '../../auth/inheritance';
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
    expect(postmanAuthBlock(item, {}, BEARER)).toBeUndefined();
    expect(
      postmanBlockedReason(item, { unsupported: { type: 'hawk', owner: 'F' } }, 'X', BEARER)
    ).toBeUndefined();
  });

  it('names its own unsupported auth, else the inherited one', () => {
    expect(postmanAuthBlock(reqItem('a', { _postman: { auth: { type: 'jwt' } } }), {})).toEqual({
      type: 'jwt',
    });
    expect(postmanAuthBlock(reqItem('a'), { unsupported: { type: 'hawk', owner: 'F' } })).toEqual({
      type: 'hawk',
      owner: 'F',
    });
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
    expect(postmanAuthBlock(ws(bag), {})).toEqual({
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
    expect(block).toEqual({ type: 'opencollection:bearer' });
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
      expect(postmanAuthBlock(ws, {})).toBeUndefined();
    }
  });

  it('"No Auth" is sendable, even below an unsupported container', () => {
    const hawk = { unsupported: { type: 'hawk', owner: 'F' } };
    expect(postmanAuthBlock(reqItem('a', { _postman: { noauth: true } }), hawk)).toBeUndefined();
    expect(postmanAuthBlock(reqItem('a'), hawk, { type: 'none', inherit: false })).toBeUndefined();
    expect(postmanAuthBlock(reqItem('a'), hawk, { type: 'none' })).toEqual(hawk.unsupported);
  });

  it('a choice made in the tab lifts the refusal of the request itself, not of its folder', () => {
    const jwt = reqItem('a', { _postman: { auth: { type: 'jwt' } } });
    const hawk = { type: 'hawk', owner: 'F' };
    expect(postmanAuthBlock(jwt, {}, { type: 'none', inherit: false })).toBeUndefined();
    expect(postmanAuthBlock(jwt, {}, { type: 'none', inherit: true })).toBeUndefined();
    expect(postmanAuthBlock(jwt, { unsupported: hawk }, { type: 'none', inherit: true })).toEqual(
      hawk
    );
  });

  it('describes a block with the sender named', () => {
    expect(describePostmanAuthBlock({ type: 'hawk' }, 'the CLI')).toBe(
      'not sent: Postman auth type "hawk" is not supported by Restura (imported as no auth); ' +
        'the CLI will not send it unauthenticated. Choose a supported auth or "No Auth", or exclude the request.'
    );
  });
});

describe('nextPostmanAuthGuard', () => {
  it('a configured or "No Auth" container ends the refusal of one above; a plain folder keeps it', () => {
    const folder = (extra: Record<string, unknown>) =>
      ({ id: 'f', name: 'F', type: 'folder', items: [], ...extra }) as CollectionItem;
    const hawk = nextPostmanAuthGuard({}, folder({ _postman: { auth: { type: 'hawk' } } }));
    expect(hawk).toEqual({ unsupported: { type: 'hawk', owner: 'F' } });
    expect(nextPostmanAuthGuard(hawk, folder({ auth: BEARER }))).toEqual({});
    expect(nextPostmanAuthGuard(hawk, folder({ _postman: { noauth: true } }))).toEqual({});
    expect(nextPostmanAuthGuard(hawk, folder({ auth: { type: 'none', inherit: false } }))).toEqual(
      {}
    );
    expect(nextPostmanAuthGuard(hawk, folder({}))).toBe(hawk);
  });
});

describe('postmanBlockedReasonFor', () => {
  it('walks folders to the request and returns undefined for unknown ids', () => {
    const { collection } = importPostmanCollection({
      info: { name: 'C', schema: V21 },
      auth: { type: 'bearer', bearer: [{ key: 'token', value: 't' }] },
      item: [
        { name: 'Plain', item: [{ name: 'Inner', request: 'https://x/i' }] },
        {
          name: 'HF',
          auth: { type: 'hawk', hawk: [] },
          item: [{ name: 'Child', request: 'https://x/c' }],
        },
      ],
    });
    const id = (folder: number) => collection.items[folder]?.items?.[0]?.request?.id ?? '';
    expect(postmanBlockedReasonFor(collection, id(0), 'Restura')).toBeUndefined();
    expect(postmanBlockedReasonFor(collection, id(1), 'Restura')).toMatch(/inherited from "HF"/);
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
    expect(findAuthPlacement(collection, item.request?.id ?? '')).toMatchObject({ noAuth: true });
  });
});

describe('refusal wording names the tool the collection came from', () => {
  it('says Hoppscotch / Bruno instead of Postman for importer-set markers', () => {
    expect(describePostmanAuthBlock({ type: 'bruno:akamai-edgegrid' }, 'Restura')).toMatch(
      /^not sent: Bruno auth type "akamai-edgegrid"/
    );
  });

  it('keeps the Postman wording for Postman markers', () => {
    expect(describePostmanAuthBlock({ type: 'hawk' }, 'Restura')).toMatch(
      /^not sent: Postman auth type "hawk"/
    );
  });
});
