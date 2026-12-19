import { describe, expect, it } from 'vitest';
import { findInErrorChain, messageWithRootCause } from './error-chain';

class Marked extends Error {}
const isMarked = (err: Error): err is Marked => err instanceof Marked;

describe('error chains', () => {
  it('finds a matching error through cause and AggregateError members', () => {
    const marked = new Marked('refused');
    const wrapped = new Error('Cannot connect.', {
      cause: new AggregateError([new Error('other'), new Error('dial', { cause: marked })], 'all'),
    });
    expect(findInErrorChain(wrapped, isMarked)).toBe(marked);
    expect(findInErrorChain(marked, isMarked)).toBe(marked);
    expect(findInErrorChain('text', isMarked)).toBeUndefined();
    expect(findInErrorChain(new Error('plain'), isMarked)).toBeUndefined();
  });

  it('stops searching past six levels', () => {
    let err: Error = new Marked('deep');
    for (let depth = 0; depth < 7; depth += 1) err = new Error(`level ${depth}`, { cause: err });
    expect(findInErrorChain(err, isMarked)).toBeUndefined();
    expect(messageWithRootCause(err)).not.toContain('deep');
  });

  it('appends the innermost cause when it adds something', () => {
    const root = new Error("Broker login 'x' could not load AWS credentials.");
    const outer = new Error('Cannot connect to any broker.', {
      cause: new AggregateError([new Error('SASL failed.', { cause: root })], 'Connection failed.'),
    });
    expect(messageWithRootCause(outer)).toBe(
      "Cannot connect to any broker. Broker login 'x' could not load AWS credentials."
    );
  });

  it('keeps the message alone when the cause adds nothing', () => {
    expect(messageWithRootCause(new Error('solo'))).toBe('solo');
    expect(messageWithRootCause(new Error('a: inner', { cause: new Error('inner') }))).toBe(
      'a: inner'
    );
    expect(messageWithRootCause(new Error('outer', { cause: new Error('') }))).toBe('outer');
    expect(messageWithRootCause(new Error('outer', { cause: 'not an error' }))).toBe('outer');
    expect(messageWithRootCause(42)).toBe('42');
  });
});
