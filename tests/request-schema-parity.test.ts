/**
 * Every edit to a request is parsed with these schemas (`validateRequestUpdate`)
 * and Zod drops the keys a schema does not list. A field that exists on the
 * type but not in the schema is therefore lost on the next edit, with no error.
 * That is how per-request certificates went missing. The checks run at compile
 * time (`npm run type-check:all`).
 */
import type {
  grpcRequestSchema,
  httpRequestSchema,
  mcpRequestSchema,
  requestSettingsSchema,
  sseRequestSchema,
} from '@shared/schemas/app';
import { describe, it } from 'vitest';
import type { z } from 'zod';
import type { GrpcRequest, HttpRequest, McpRequest, RequestSettings, SseRequest } from '@/types';
import { type Equals, expectTypeEqual } from './helpers/typeEquality';

/** Fields of `Type` that parsing with `Schema` would drop. */
type Dropped<Type, Schema extends z.ZodType> = Exclude<keyof Type, keyof z.infer<Schema>>;

describe('request schemas list every request field', () => {
  it('no field is dropped when a request is validated (compile-time)', () => {
    expectTypeEqual<Equals<Dropped<RequestSettings, typeof requestSettingsSchema>, never>>();
    expectTypeEqual<Equals<Dropped<HttpRequest, typeof httpRequestSchema>, never>>();
    expectTypeEqual<
      Equals<Dropped<HttpRequest['body'], typeof httpRequestSchema.shape.body>, never>
    >();
    expectTypeEqual<Equals<Dropped<GrpcRequest, typeof grpcRequestSchema>, never>>();
    expectTypeEqual<Equals<Dropped<SseRequest, typeof sseRequestSchema>, never>>();
    expectTypeEqual<Equals<Dropped<McpRequest, typeof mcpRequestSchema>, never>>();
  });
});
