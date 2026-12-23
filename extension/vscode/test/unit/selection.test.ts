import { describe, expect, it } from 'vitest';
// The real filter, so a change to the CLI's pattern rules fails here.
import { applyFilters } from '../../../../cli/src/runner/filter';
import {
  type CliRequestRunResult,
  indexResults,
  resultKey,
} from '../../src/offering2_test/cliResult';
import { selectRequests } from '../../src/offering2_test/selection';

const request = (path: string) => {
  const folderPath = path.split('/');
  const name = folderPath.pop() ?? '';
  return { folderPath, name, relativePath: path, request: { name } };
};

/** The paths the CLI would run for a selection. */
function run(selected: string[], all: string[]): string[] {
  const selection = selectRequests(selected.map(request), all.map(request));
  return applyFilters(all.map(request), selection).map((r) => r.relativePath);
}

describe('selectRequests', () => {
  it.each([
    ['a name that starts another', ['users'], ['users', 'users-delete', 'delete users']],
    ['the same name in a folder', ['List'], ['List', 'admin/List', 'admin/users/List']],
    ['the same path under a folder', ['a/List'], ['a/List', 'x/a/List', 'xa/List']],
    ['pattern characters', ['a (1)+?.*'], ['a (1)+?.*', 'a (1)+?.b', 'a 1']],
    ['a leading dash', ['--bail'], ['--bail', 'x']],
    [
      'a name that ends another',
      ['Users', 'a/Delete Users'],
      ['Users', 'a/Delete Users', 'Delete Users'],
    ],
    ['several requests', ['a/x', 'y'], ['a/x', 'y', 'b/x', 'b/y']],
  ])('runs only the selected requests: %s', (_label, selected, all) => {
    expect(run(selected, all)).toEqual(selected);
  });

  it('keeps a selected request that ends like an unselected one', () => {
    expect(run(['List', 'x admin/List'], ['List', 'admin/List', 'x admin/List'])).toEqual(
      expect.arrayContaining(['List', 'x admin/List'])
    );
  });
});

describe('indexResults', () => {
  it('keeps the results of requests that share a name apart, in order', () => {
    const result = (status: number) =>
      ({
        request: { folderPath: ['a'], relativePath: 'a/x', type: 'http', request: { name: 'x' } },
        status,
      }) as CliRequestRunResult;
    const index = indexResults([result(200), result(500)]);
    expect(index.get(resultKey(['a'], 'x'))?.map((r) => r.status)).toEqual([200, 500]);
  });
});
