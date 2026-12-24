import { describe, expect, it } from 'vitest';
import type { CollectionRequest } from '@/types';
import { requestContentKey } from '../requestContentKey';
import { requestTarget } from '../storedRequest';

const request = (extra: object) => ({ type: 'http', ...extra }) as unknown as CollectionRequest;

describe('requestContentKey', () => {
  it('treats empty the same however it is written, but not a gap in a list', () => {
    expect(requestContentKey({ name: '' })).toBe('');
    expect(requestContentKey({ name: 'a', request: request({ id: '1', body: null }) })).toBe(
      requestContentKey({ name: 'a', request: request({ id: '2', body: '', headers: [] }) })
    );
    const list = (...params: unknown[]) =>
      requestContentKey({ name: 'a', request: request({ params }) });
    expect(list(null, 'x')).not.toBe(list('x'));
  });
});

describe('requestTarget', () => {
  const mcp = (defaultParams: unknown) =>
    requestTarget(request({ type: 'mcp', url: 'https://a.test', defaultParams }));

  it('is undefined for nothing to call', () => {
    expect(requestTarget(undefined)).toBeUndefined();
    expect(requestTarget(request({ url: '' }))).toBeUndefined();
  });

  it('tells MCP calls apart by tool or resource, and by text while the JSON is unfinished', () => {
    expect(mcp('{"uri":"file:///a","x":1}')).toBe(mcp('{"uri":"file:///a","x":2}'));
    expect(mcp('{"uri":"file:///a"}')).not.toBe(mcp('{"uri":"file:///b"}'));
    expect(mcp('{"name":')).not.toBe(mcp('{"na'));
    expect(mcp('[1]')).toBe(mcp(undefined));
  });
});
