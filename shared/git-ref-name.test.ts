import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { gitRefNameProblem } from './git-ref-name';

const git = (name: string): boolean => {
  try {
    execFileSync('git', ['check-ref-format', '--branch', name], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
};

describe('gitRefNameProblem', () => {
  it.each([
    'main',
    'fix/#123',
    'feat/Ünï',
    'renovate/foo@2',
    'a+b',
    'a.b/c',
    'x@',
    '日本/語',
    'feature/x y',
    '-x',
    'a..b',
    'a@{1}',
    'a:b',
    'a~1',
    'a^',
    'a?',
    'a*',
    'a[b',
    'a\\b',
    '/a',
    'a/',
    'a//b',
    '.a',
    'a/.b',
    'a.',
    'a.lock',
    'a.lock/b',
    'a\tb',
  ])('agrees with git about %j', (name) => {
    expect(gitRefNameProblem(name) === null).toBe(git(name));
  });

  it('answers in words, naming the branch', () => {
    expect(gitRefNameProblem('feature/x y')).toMatch(/^"feature\/x y" is not a valid .* spaces/);
    expect(gitRefNameProblem('@')).toMatch(/cannot be "@"/);
    expect(gitRefNameProblem('')).toBe('Enter a branch name.');
    expect(gitRefNameProblem('x'.repeat(256))).toMatch(/at most 255/);
  });
});
