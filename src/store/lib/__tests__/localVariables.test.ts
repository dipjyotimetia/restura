import { describe, expect, it } from 'vitest';
import type { Collection, ScopedVariable } from '@/types';
import { keepLocalVariables } from '../localVariables';

const variable = (key: string, value: string, extra: Partial<ScopedVariable> = {}) => ({
  id: `${key}-${value}`,
  key,
  value,
  enabled: true,
  ...extra,
});
const collection = (variables?: ScopedVariable[], inFolder?: ScopedVariable[]): Collection => ({
  id: 'c',
  name: 'Shop',
  ...(variables && { variables }),
  items: [
    {
      id: 'f',
      name: 'Folder',
      type: 'folder',
      items: [],
      ...(inFolder && { variables: inFolder }),
    },
  ],
});
const keys = (list: ScopedVariable[] | undefined) => list?.map(({ key }) => key);

describe('keepLocalVariables', () => {
  it('puts "Keep local" variables back where they were, in folders too', () => {
    const mine = variable('mine', 'x', { private: true });
    const open = collection([variable('a', '1'), mine, variable('b', '2')], [mine]);
    const fromDisk = collection([variable('a', '9'), variable('b', '2'), variable('new', '3')]);
    keepLocalVariables(open, fromDisk);
    expect(keys(fromDisk.variables)).toEqual(['a', 'mine', 'b', 'new']);
    expect(fromDisk.variables?.[0]?.value).toBe('9');
    expect(fromDisk.items[0]?.variables).toEqual([mine]);
  });

  it('keeps what a secret variable points to, which its file cannot hold', () => {
    const secret = { secret: true };
    const handle = { kind: 'handle' as const, id: 'h1' };
    const open = collection([
      variable('ref', '{{other}}', secret),
      variable('stored', '', { ...secret, secretRef: handle }),
      variable('literal', 'SECRET', secret),
      variable('plain', 'now public', secret),
    ]);
    const fromDisk = collection([
      variable('ref', '', secret),
      variable('stored', '', secret),
      variable('literal', '', secret),
      variable('plain', 'theirs'),
      variable('unknown', '', secret),
    ]);
    keepLocalVariables(open, fromDisk);
    expect(fromDisk.variables).toMatchObject([
      { value: '{{other}}' },
      { secretRef: handle },
      { value: '' },
      { value: 'theirs' },
      { value: '' },
    ]);
  });

  it('adds nothing where there was nothing', () => {
    const fromDisk = collection();
    keepLocalVariables(collection([]), fromDisk);
    keepLocalVariables(collection(), fromDisk);
    expect(fromDisk).toEqual(collection());
  });
});
