import * as fc from 'fast-check';
import { expect, it } from 'vitest';
import type { Collection, Environment, ScopedVariable } from '../types';
import { withEnvironments } from './environments';
import { type OpenCollection, openCollectionSchema } from './schemas';

const MARK = 'S3CR3T';
const variable = fc
  .record({
    id: fc.uuid(),
    key: fc.constantFrom('host', 'password', 'apiToken', 'plain'),
    enabled: fc.boolean(),
    kind: fc.constantFrom('plain', 'secret', 'private', 'handle', 'login'),
  })
  .map(({ kind, ...row }): ScopedVariable => {
    const isNamedSecret = row.key === 'password' || row.key === 'apiToken';
    if (kind === 'secret') return { ...row, value: MARK, secret: true };
    if (kind === 'private') return { ...row, value: MARK, private: true };
    if (kind === 'handle') {
      return { ...row, value: '', secretRef: { kind: 'handle', id: 'h', label: MARK } };
    }
    if (kind === 'login') return { ...row, value: `https://me:${MARK}@api.test/` };
    return { ...row, value: isNamedSecret ? MARK : 'visible' };
  });
const environments = fc.array(fc.array(variable, { maxLength: 5 }), { maxLength: 4 }).map((all) =>
  all.map(
    (variables, i): Environment => ({
      id: `e${i}`,
      name: `env ${i}`,
      collectionId: i === 3 ? 'other' : 'c',
      ...(i === 1 ? { parentId: 'e0' } : {}),
      variables,
    })
  )
);

const collection: Collection = { id: 'c', name: 'C', items: [] };
const document = (): OpenCollection => ({
  opencollection: '1.0.0',
  info: { name: 'C' },
  config: { environments: [{ name: 'default', variables: [{ name: 'v', value: '1' }] }] },
  extensions: { 'x-other': { kept: true } },
});

it('writes no secret value, changes no input and makes a valid document', () => {
  fc.assert(
    fc.property(environments, (all) => {
      const oc = document();
      const out = withEnvironments(oc, collection, all);
      expect(JSON.stringify(out)).not.toContain(MARK);
      expect(oc).toEqual(document());
      expect(out.extensions).toMatchObject({ 'x-other': { kept: true } });
      const names = openCollectionSchema.parse(out).config?.environments?.map(({ name }) => name);
      const owned = all.filter((e) => e.collectionId === 'c').map((e) => e.name);
      expect(names).toEqual(['default', ...owned]);
    })
  );
});

it('returns the document itself when the collection owns no environment', () => {
  const oc = document();
  expect(withEnvironments(oc, collection, [])).toBe(oc);
});
