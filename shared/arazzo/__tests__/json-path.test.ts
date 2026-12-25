import { describe, expect, it } from 'vitest';
import { queryJsonPath } from '../expression';
import { findJsonPath, JsonPathSyntaxError, jsonPathProblem } from '../json-path';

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
const ids = (path: string) => findJsonPath(json, path).map((v) => (v as { id: number }).id);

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
    expect(() => findJsonPath(json, path)).toThrow(JsonPathSyntaxError);
    expect(jsonPathProblem(path)).toContain(`JSONPath '${path}' is not valid at`);
  });

  it('has no problem with a valid path', () => {
    expect(jsonPathProblem('$.items[?@.id == 2].name')).toBeUndefined();
  });
});

describe('queryJsonPath', () => {
  it('still reads a path only the earlier dialect allowed', () => {
    expect(queryJsonPath(json, '$.items[(@.length-1)].id')).toEqual([3]);
  });
});
