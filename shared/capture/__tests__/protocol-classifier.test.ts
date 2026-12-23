import { describe, expect, it } from 'vitest';
import { classifyProtocol } from '../protocol-classifier';
import type { CapturedHeader } from '../types';

const h = (name: string, value: string): CapturedHeader => ({ name, value });

describe('classifyProtocol', () => {
  it('classifies a plain JSON POST as rest', () => {
    const r = classifyProtocol({
      url: 'https://api.example.com/users',
      requestHeaders: [h('content-type', 'application/json')],
      requestBodyText: '{"name":"ada"}',
    });
    expect(r.protocol).toBe('rest');
  });

  it('classifies a GraphQL body by its shape', () => {
    const r = classifyProtocol({
      url: 'https://api.example.com/api',
      requestHeaders: [h('content-type', 'application/json')],
      requestBodyText: '{"query":"query GetUser { user { id } }","operationName":"GetUser"}',
    });
    expect(r.protocol).toBe('graphql');
    expect(r.graphql?.operationName).toBe('GetUser');
    expect(r.graphql?.operationType).toBe('query');
  });

  it('classifies by /graphql url even without a recognizable body', () => {
    const r = classifyProtocol({
      url: 'https://api.example.com/graphql',
      requestHeaders: [h('content-type', 'application/json')],
      requestBodyText: '{"query":"mutation { signup }"}',
    });
    expect(r.protocol).toBe('graphql');
    expect(r.graphql?.operationType).toBe('mutation');
  });

  it('classifies grpc-web by request content-type', () => {
    const r = classifyProtocol({
      url: 'https://api.example.com/pkg.Svc/Method',
      requestHeaders: [h('content-type', 'application/grpc-web+proto')],
    });
    expect(r.protocol).toBe('grpc-web');
  });

  it.each([
    ['a search body', 'https://a.test/search', '{"query":"shoes","page":2}'],
    ['a search for a GraphQL word', 'https://a.test/search', '{"query":"query builders"}'],
    ['a page load of the endpoint', 'https://a.test/graphql', undefined],
  ])('keeps %s as rest', (_label, url, requestBodyText) => {
    const requestHeaders = [h('content-type', 'application/json')];
    const input = { url, requestHeaders, ...(requestBodyText ? { requestBodyText } : {}) };
    expect(classifyProtocol(input).protocol).toBe('rest');
  });

  it('recognises shorthand, commented and GET queries', () => {
    const requestHeaders = [h('content-type', 'application/json')];
    for (const query of [
      '{ me { id } }',
      '# who\n query Me { me { id } }',
      'fragment F on U { id }',
    ]) {
      const requestBodyText = JSON.stringify({ query });
      expect(
        classifyProtocol({ url: 'https://a.test/x', requestHeaders, requestBodyText })
      ).toMatchObject({ protocol: 'graphql' });
    }
    expect(
      classifyProtocol({ url: 'https://a.test/graphql?query={me{id}}', requestHeaders: [] })
        .protocol
    ).toBe('graphql');
  });

  // WebSocket/SSE classification is the normalizer's job (see cdp-normalizer
  // tests), not the request-time classifier's.
});
