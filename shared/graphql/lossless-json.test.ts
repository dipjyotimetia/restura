import { describe, expect, it } from 'vitest';
import type { HttpRequest } from '../types';
import { injectGraphQLBody, injectJsonText } from './inject';
import { parseJsonLossless } from './lossless-json';
import { graphqlEnvelopeFromBody } from './wire';

const VARS =
  '{"id": 9007199254740993, "price": 1.0, "exp": 1e2, "s": "{{x}}", "n": [12345678901234567890]}';
const inject = (t: string) => t.replace('{{x}}', 'ok');

describe('lossless GraphQL variables (G-6)', () => {
  it('parseJsonLossless round-trips big ints and 1.0 tokens', () => {
    expect(JSON.stringify(parseJsonLossless('{"a":9007199254740993,"b":1.0,"c":2}'))).toBe(
      '{"a":9007199254740993,"b":1.0,"c":2}'
    );
  });

  it('injectJsonText keeps numeric tokens while substituting strings', () => {
    expect(injectJsonText(VARS, inject)).toBe(
      '{"id":9007199254740993,"price":1.0,"exp":1e2,"s":"ok","n":[12345678901234567890]}'
    );
  });

  it('graphqlEnvelopeFromBody puts the original numeric tokens on the wire', () => {
    const body = {
      type: 'graphql',
      raw: 'query Q { a }',
      graphqlVariables: VARS,
    } as HttpRequest['body'];
    const wire = JSON.stringify(graphqlEnvelopeFromBody(injectGraphQLBody(body, inject)));
    expect(wire).toBe(
      '{"query":"query Q { a }","variables":{"id":9007199254740993,"price":1.0,"exp":1e2,"s":"ok","n":[12345678901234567890]},"operationName":"Q"}'
    );
  });
});
