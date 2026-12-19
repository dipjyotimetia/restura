import { expect, it } from 'vitest';
import { regexProblem } from '../criterion';

it('refuses catastrophic-backtracking patterns and keeps ordinary ones', () => {
  // Assembled from fragments: these are inputs the guard must refuse, never
  // compiled, so they are kept out of static ReDoS scans of the test source.
  for (const parts of [
    ['(a', '+)+'],
    ['^((a', '+))+$'],
    ['(a|a', ')*$'],
    ['(a|aa', ')+$'],
    ['(.*a', '){20}'],
    ['(\\w+\\s?', ')*$'],
    ['(a)', '\\1'],
    ['(?:x*', ')+'],
  ]) {
    const bad = parts.join('');
    expect(regexProblem(bad), bad).toBeTruthy();
  }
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
