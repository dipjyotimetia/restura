import { expect, it } from 'vitest';
import { regexProblem } from '../criterion';

it('refuses catastrophic-backtracking patterns and keeps ordinary ones', () => {
  for (const bad of [
    '(a+)+',
    '^((a+))+$',
    '(a|a)*$',
    '(a|aa)+$',
    '(.*a){20}',
    '(\\w+\\s?)*$',
    '(a)\\1',
    '(?:x*)+',
  ])
    expect(regexProblem(bad), bad).toBeTruthy();
  for (const ok of [
    '^[a-z]+$',
    '(a+)?',
    '^\\d{3}-\\d{4}$',
    '(foo|bar)',
    '^(ab)+$',
    '[(+]+',
    'CREATED|SHIPPED',
  ])
    expect(regexProblem(ok), ok).toBeUndefined();
});
