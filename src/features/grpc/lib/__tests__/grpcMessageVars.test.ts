import { describe, expect, it, vi } from 'vitest';
import { GrpcClientError, prepareGrpcRequest } from '../grpcClient';
import { substituteJsonMessage } from '../grpcMessageVars';

const resolver = (vars: Record<string, string>) => (text: string) =>
  text.replace(/\{\{([^{}]+)\}\}/g, (t, k: string) => vars[k] ?? t);

describe('substituteJsonMessage empty input', () => {
  it('returns an empty message untouched without calling the resolver', () => {
    const resolve = vi.fn((t: string) => t);
    expect(substituteJsonMessage('', resolve)).toBe('');
    expect(resolve).not.toHaveBeenCalled();
  });
});

describe('G-14: JSON-safe variable substitution', () => {
  it('escapes quotes, backslashes and newlines inside string literals', () => {
    const out = substituteJsonMessage('{"name":"{{n}}","k":"x"}', resolver({ n: 'a"b\\c\nd' }));
    expect(JSON.parse(out)).toEqual({ name: 'a"b\\c\nd', k: 'x' });
  });

  it('cannot inject extra fields through a value', () => {
    const out = substituteJsonMessage('{"a":"{{n}}"}', resolver({ n: '","admin":"true' }));
    expect(JSON.parse(out)).toEqual({ a: '","admin":"true' });
  });

  it('leaves the raw text (big ints) untouched when nothing is substituted', () => {
    expect(substituteJsonMessage('{"id":12345678901234567890}', resolver({}))).toBe(
      '{"id":12345678901234567890}'
    );
  });

  it('still escapes values inside strings when a bare token is present', () => {
    expect(
      substituteJsonMessage('{"n": {{count}}, "s": "{{s}}"}', resolver({ count: '5', s: 'a"b' }))
    ).toBe('{"n": 5, "s": "a\\"b"}');
  });

  it('falls back to plain text for non-JSON messages', () => {
    expect(substituteJsonMessage('{"n": {{count}}}', resolver({ count: '5' }))).toBe('{"n": 5}');
  });
});

describe('G-14: invalid JSON error carries the parser detail', () => {
  it('includes the SyntaxError message', () => {
    const req = {
      id: 'r',
      name: 'n',
      type: 'grpc',
      methodType: 'unary',
      url: 'https://example.com',
      service: 'a.B',
      method: 'C',
      metadata: [],
      message: '{oops',
      auth: { type: 'none' },
    } as never;
    try {
      prepareGrpcRequest(req, (t) => t);
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(GrpcClientError);
      expect((err as Error).message).toMatch(/^Invalid JSON message: .+/);
    }
  });
});
