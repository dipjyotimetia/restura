import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { loadIterationData } from '../../cli/src/runner/dataLoader';
import { parseDataFile } from '../../src/features/collections/lib/dataLoader';

// One data file, both readers: a run must send the same rows in the app and in CI.
it.each([
  ['quotes in an unquoted cell', 'v,j\n0x10,{"j":1}\n', [{ v: '0x10', j: '{"j":1}' }]],
  ['a repeated column', 'a,a,b\n1,2,3\n', [{ a: '1', a_1: '2', b: '3' }]],
  ['spaces around a column name', ' a , b\n1, 2\n', [{ a: '1', b: ' 2' }]],
  ['quoted cells', 'a,b\n"x, ""y""","1\n2"\n', [{ a: 'x, "y"', b: '1\n2' }]],
])('reads %s alike', async (_name, text, rows) => {
  const dir = await mkdtemp(join(tmpdir(), 'restura-data-'));
  try {
    const file = join(dir, 'rows.csv');
    await writeFile(file, text);
    expect(parseDataFile(text, 'csv')).toEqual(rows);
    expect(await loadIterationData(file)).toEqual(rows);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
