import { describe, expect, it } from 'vitest';
import { queryJsonPath } from '../expression';
import { readJsonPath } from '../json-path';

const findJsonPath = (json: unknown, path: string) => readJsonPath(path).find?.(json);

const json = {
  items: [
    { id: 1, name: 'ant', tags: ['a'], price: 5 },
    { id: 2, name: 'bee', price: 12.5, gone: null },
    { id: 3, name: "o'hare", nested: { id: 2 } },
  ],
  ids: [1, 2, 3, 4, 5],
  limit: 10,
  'odd key': { '"q"': 1 },
  same: { id: 1, name: 'ant', tags: ['a'], price: 5 },
};
const ids = (path: string) => findJsonPath(json, path)?.map((v) => (v as { id: number }).id);

describe('findJsonPath (RFC 9535)', () => {
  it.each([
    ['$.items[?@.id == 2]', [2]],
    ['$.items[?(@.id == 2)]', [2]],
    ['$.items[?@.id != 2]', [1, 3]],
    ['$.items[?@.id >= 2 && @.id <= 2]', [2]],
    ['$.items[?@.id < 2 || @.id > 2]', [1, 3]],
    ['$.items[?@.tags]', [1]],
    ['$.items[?!@.tags]', [2, 3]],
    ['$.items[?!(@.id == 1 || @.id == 3)]', [2]],
    ['$.items[?@.gone == null]', [2]],
    ['$.items[?@.price > $.limit]', [2]],
    ['$.items[?@.price == 1.25e1]', [2]],
    ["$.items[?@.name == 'bee']", [2]],
    ['$.items[?@.name < "b"]', [1]],
    ["$.items[?@.name == 'o\\'hare']", [3]],
    ["$.items[?@['nested']['id'] == 2]", [3]],
    ['$.items[?@ == $.same]', [1]],
    ['$.items[?2 == @.id]', [2]],
    ['$.items[-1]', [3]],
    ['$.items[0, 2]', [1, 3]],
    ['$.items[ 1 ]', [2]],
    ['$ .items [0]', [1]],
  ])('%s', (path, expected) => {
    expect(ids(path)).toEqual(expected);
  });

  it.each([
    ['$', [json]],
    ['$.ids[?@ == 2]', [2]],
    ['$.ids[*]', [1, 2, 3, 4, 5]],
    ['$.ids.*', [1, 2, 3, 4, 5]],
    ['$.ids[1:3]', [2, 3]],
    ['$.ids[-2:]', [4, 5]],
    ['$.ids[::2]', [1, 3, 5]],
    ['$.ids[::-1]', [5, 4, 3, 2, 1]],
    ['$.ids[3:0:-2]', [4, 2]],
    ['$.ids[::0]', []],
    ['$.ids[9]', []],
    ['$.ids.length', []],
    ['$.limit[0]', []],
    ['$.limit[0:1]', []],
    ['$.missing.id', []],
    ['$.constructor', []],
    ['$..id', [1, 2, 3, 2, 1]],
    ['$..[0]', [json.items[0], 'a', 1, 'a']],
    ['$..nested.*', [2]],
    ["$['odd key']['\"q\"']", [1]],
    ['$["odd key"]["\\"q\\""]', [1]],
  ])('%s', (path, expected) => {
    expect(findJsonPath(json, path)).toEqual(expected);
  });

  it('compares arrays and objects by their content', () => {
    const rows = [{ a: [1, 2] }, { a: [1] }, { a: { x: 1 } }, { a: { x: 1, y: 2 } }];
    expect(findJsonPath({ rows, want: [1, 2] }, '$.rows[?@.a == $.want]')).toEqual([rows[0]]);
    expect(findJsonPath({ rows, want: { x: 1 } }, '$.rows[?@.a == $.want]')).toEqual([rows[2]]);
  });

  it.each([
    'items',
    '$.',
    '$.items[',
    '$.items[0',
    '$.items[?]',
    '$.items[?@.id == ]',
    '$.items[?(@.id == 1]',
    '$.items[?@.* == 1]',
    '$.items[?1]',
    '$.items[?length(@.name) > 3]',
    '$.items[?@.name =~ /a/]',
    '$.items extra',
    "$['\\q']",
  ])('refuses %s', (path) => {
    const { find, problem } = readJsonPath(path);
    expect(find).toBeUndefined();
    expect(problem).toContain(`JSONPath '${path}' is not valid at`);
  });

  it.each(['$.items[?@.id == 2].name', '$.items[0]', '$..id', '$.rows[?@.length == 2]'])(
    'has no problem with %s',
    (path) => {
      expect(readJsonPath(path).problem).toBeUndefined();
    }
  );

  it.each([
    ['$.items.length', "'length' counts the items"],
    ["$.items['length']", "'length' counts the items"],
    ['$.items[?(@.tags.length > 0)]', "'length' counts the items"],
    ['$.items[?(@.price == 5)]', 'Write [?@.a == 5]'],
  ])('says that %s keeps its older meaning', (path, reason) => {
    expect(readJsonPath(path).problem).toContain(reason);
  });
});

describe('queryJsonPath', () => {
  it('still reads a path only the earlier dialect allowed', () => {
    expect(queryJsonPath(json, '$.items[(@.length-1)].id')).toEqual([3]);
  });

  const cart = {
    items: [
      { id: 1, price: 5, tags: ['a'], ok: true, size: { w: 1 } },
      { id: 2, price: '5', tags: [], ok: false, gone: null },
    ],
    limit: 1,
    ids: [1, 2, 3],
    byId: { '0': 'zero' },
    "it's": 4,
  };
  const found = (path: string) =>
    queryJsonPath(cart, path).map((v) => (v as { id?: number }).id ?? v);

  it.each([
    ['$.items[?(@.tags.length > 0)]', [1]],
    ['$.items.length', [2]],
    ['$.items[?(@.price==5)]', [1, 2]],
    ['$.items[?(@.price <= 5 && @.gone == null)]', [1, 2]],
    ['$.items[?(@.ok)]', [1]],
    ["$.byId['0']", ['zero']],
    ['$.byId[0]', ['zero']],
  ])('gives %s the result it always had', (path, expected) => {
    expect(found(path)).toEqual(expected);
  });

  it.each([
    ['$.items[?@.price == 5]', [1]],
    ['$.items[?@.ok]', [1, 2]],
    ['$.items[?(@.ok) && @.id == 2]', [2]],
    ['$.items[?@.tags[?(@ == "a")]]', [1]],
    ['$.items[-1]', [2]],
    ['$.ids[0, 2]', [1, 3]],
    ['$.ids[ 1: 3 ]', [2, 3]],
    ["$.items[0]['id',0]", [1]],
    ['$["it\'s"]', [4]],
    // The earlier evaluator stops at these with an error.
    ['$.items[?(@.id > $.limit)]', [2]],
    ['$.items[?(@.size.w == 1)]', [1]],
  ])('reads %s, which older versions could not, as RFC 9535', (path, expected) => {
    expect(found(path)).toEqual(expected);
  });

  it('still reports a length that cannot be read', () => {
    expect(() => queryJsonPath(cart, '$.items[?(@.size.length > 0)]')).toThrow("reading 'length'");
  });
});
