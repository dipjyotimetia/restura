import { describe, expect, it } from 'vitest';
import { gitConflictLabel } from '../gitConflictLabel';

const doc = {
  config: { environments: [{ name: 'Default', variables: [{ name: 'ver' }, { name: 'env' }] }] },
  http: { headers: [{ name: 'X-Team' }, { key: 'a/b' }, 'text'], url: 'x' },
};

describe('gitConflictLabel', () => {
  it.each([
    ['', '/'],
    ['/http/url', '/http/url'],
    ['/config/environments/0/variables/1/value', '/variables/env/value'],
    ['/http/headers/0/value', '/http/headers/X-Team/value'],
    ['/http/headers/1', '/http/headers/a/b'],
    ['/http/headers/2', '/http/headers/#3'],
    ['/http/headers/9/value', '/http/headers/#10/value'],
    ['/gone/a~1b~0c', '/gone/a/b~c'],
  ])('%s reads %s', (pointer, label) => {
    expect(gitConflictLabel(doc, pointer)).toBe(label);
  });
});
