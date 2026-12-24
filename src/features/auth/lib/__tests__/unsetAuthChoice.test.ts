import { describe, expect, it } from 'vitest';
import type { AuthConfig, Collection, CollectionItem } from '@/types';
import { unsetAuthChoiceFor } from '../unsetAuthChoice';

const BEARER: AuthConfig = { type: 'bearer', bearer: { token: 't' } };
const NONE: AuthConfig = { type: 'none' };

function choice(parts: { item?: object; folder?: object; root?: object }, live: AuthConfig = NONE) {
  const item = {
    id: 'i',
    name: 'R',
    type: 'request',
    request: { id: 'r', name: 'R', type: 'http', auth: NONE },
    ...parts.item,
  } as CollectionItem;
  const folder = { id: 'f', name: 'F', type: 'folder', items: [item], ...parts.folder };
  const collection = { id: 'c', name: 'C', items: [folder], ...parts.root } as Collection;
  const other = { id: 'o', name: 'O', items: [] };
  return unsetAuthChoiceFor([other, collection], 'r', live);
}

describe('unsetAuthChoiceFor', () => {
  const root = { auth: BEARER };
  const noauth = { _postman: { noauth: true } };
  const hawk = { _postman: { auth: { type: 'hawk' } } };

  it('is not needed where nothing can be inherited', () => {
    expect(choice({})).toBeUndefined();
    expect(unsetAuthChoiceFor([], 'r', NONE)).toBeUndefined();
  });

  it.each([
    ['a plain request', { root }, 'inherit', 'Inherit (Bearer)', false],
    ['an imported "No Auth"', { root, item: noauth }, 'no-auth', 'Inherit (Bearer)', true],
    ['the same with nothing above', { item: noauth }, 'no-auth', 'Inherit', true],
    ['a "No Auth" folder', { root, folder: noauth }, 'inherit', 'Inherit (No Auth)', false],
    ['an unsupported auth', { root, item: hawk }, undefined, 'Inherit (Bearer)', true],
    ['an unsupported folder auth', { folder: hawk }, 'inherit', 'Inherit', false],
  ] as const)('%s', (_label, parts, selected, inheritLabel, pinInherit) => {
    expect(choice(parts)).toEqual({ selected, inheritLabel, pinInherit });
  });

  it('follows the choice made in the tab', () => {
    expect(choice({ root }, { type: 'none', inherit: false })?.selected).toBe('no-auth');
    expect(choice({}, { type: 'none', inherit: false })?.selected).toBe('no-auth');
    for (const item of [noauth, hawk]) {
      expect(choice({ root, item }, { type: 'none', inherit: true })?.selected).toBe('inherit');
      expect(choice({ root, item }, { type: 'none', inherit: false })?.selected).toBe('no-auth');
    }
  });
});
