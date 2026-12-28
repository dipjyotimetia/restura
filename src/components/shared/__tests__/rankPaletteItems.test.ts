import { describe, expect, it } from 'vitest';
import type { PaletteItem } from '../CommandPaletteParts';
import { rankPaletteItems } from '../lib/rankPaletteItems';

const item = (group: PaletteItem['group'], name: string, path?: string): PaletteItem =>
  ({ id: name, kind: 'action', group, name, path, onSelect: () => undefined }) as PaletteItem;

const ITEMS = [
  item('Requests', 'Echo a JSON POST', 'Restura Echo (sample) / HTTP'),
  item(
    'Requests',
    'VeryLongRequestNameWithoutAnySpacesManagingEveryNovelDeviceAtOnce',
    'Console demo'
  ),
  item('Requests', 'Import collection smoke test'),
  item('Actions', 'Generate code for current request'),
  item('Actions', 'Import collection'),
  item('Actions', 'Toggle network console'),
  item('Settings', 'Show welcome tour'),
  item('Settings', 'Manage environments'),
];
const names = (query: string) => rankPaletteItems(ITEMS, query).map((i) => i.name);

describe('rankPaletteItems', () => {
  it('keeps the list as it is without a query', () => {
    expect(names('  ')).toEqual(ITEMS.map((i) => i.name));
  });

  it.each([
    ['console', 'Toggle network console'],
    ['tour', 'Show welcome tour'],
    ['Manage environments', 'Manage environments'],
    ['environments manage', 'Manage environments'],
    ['import collection', 'Import collection'],
    ['generate code', 'Generate code for current request'],
  ])('puts the item that says "%s" first', (query, first) => {
    expect(names(query)[0]).toBe(first);
  });

  it('leaves out loose letters when words match, and the rest of a group follows its best', () => {
    expect(names('tour')).toEqual(['Show welcome tour']);
    expect(names('console')).toHaveLength(2);
  });

  it('still finds an item by loose letters', () => {
    expect(names('tnc')).toContain('Toggle network console');
    expect(names('qqq')).toEqual([]);
  });
});
