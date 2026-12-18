import { describe, expect, it } from 'vitest';
import { chipForRequest } from '../CommandPaletteParts';

describe('chipForRequest', () => {
  it('shows the verb for HTTP and the protocol for everything else', () => {
    expect(chipForRequest({ type: 'http', method: 'POST', body: { type: 'json' } })).toEqual({
      method: 'POST',
    });
    expect(chipForRequest({ type: 'grpc' })).toEqual({ proto: 'grpc' });
  });

  it('shows GraphQL, not POST, for an HTTP request with a GraphQL body', () => {
    expect(chipForRequest({ type: 'http', method: 'POST', body: { type: 'graphql' } })).toEqual({
      proto: 'graphql',
    });
  });
});
