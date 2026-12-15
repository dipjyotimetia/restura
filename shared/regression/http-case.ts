import { z } from 'zod';
import { sha256Hex } from '../protocol/crypto-utils';

export const HTTP_REGRESSION_MAX_BYTES = 64 * 1024;
const MAX_SELECTIONS = 32;
const id = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/);
const safeInteger = z
  .number()
  .refine((value) => Number.isSafeInteger(value) && !Object.is(value, -0));
const scalar = z.union([z.string().max(1024), safeInteger, z.boolean(), z.null()]);
const status = z.number().int().min(100).max(599);
const selection = z.discriminatedUnion('kind', [
  z.strictObject({ id, kind: z.literal('status'), value: status }),
  z.strictObject({ id, kind: z.literal('json'), value: scalar }),
  z.strictObject({ id, kind: z.literal('header'), value: z.string().max(1024) }),
]);
const observation = z.strictObject({ selections: z.array(selection).min(1).max(MAX_SELECTIONS) });
const caseSchema = z.strictObject({
  schemaVersion: z.literal(1),
  caseId: id,
  revision: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  collectionId: id,
  requestId: id,
  observation,
  observationDigest: z.string().regex(/^[0-9a-f]{64}$/),
  assertions: z
    .array(z.strictObject({ selectionId: id, equals: scalar }))
    .min(1)
    .max(MAX_SELECTIONS),
});

export type HttpRegressionCase = z.infer<typeof caseSchema>;
export type HttpRegressionObservation = z.infer<typeof observation>;
export type HttpRegressionCaseError =
  | 'invalid-case'
  | 'unsupported-schema'
  | 'duplicate-selection'
  | 'duplicate-assertion'
  | 'unknown-selection'
  | 'invalid-expected-value';
export type ParseHttpRegressionCaseResult =
  | { ok: true; value: HttpRegressionCase }
  | { ok: false; reason: HttpRegressionCaseError };

export function parseHttpRegressionCase(input: unknown): ParseHttpRegressionCaseResult {
  if (
    typeof input === 'object' &&
    input !== null &&
    'schemaVersion' in input &&
    typeof input.schemaVersion === 'number' &&
    input.schemaVersion !== 1
  ) {
    return { ok: false, reason: 'unsupported-schema' };
  }
  const result = caseSchema.safeParse(input);
  if (!result.success) return { ok: false, reason: 'invalid-case' };

  const selections = new Map<string, HttpRegressionObservation['selections'][number]>();
  for (const item of result.data.observation.selections) {
    if (selections.has(item.id)) return { ok: false, reason: 'duplicate-selection' };
    selections.set(item.id, item);
  }
  const checked = new Set<string>();
  for (const assertion of result.data.assertions) {
    if (checked.has(assertion.selectionId)) return { ok: false, reason: 'duplicate-assertion' };
    checked.add(assertion.selectionId);
    const item = selections.get(assertion.selectionId);
    if (!item) return { ok: false, reason: 'unknown-selection' };
    if (
      (item.kind === 'status' && !status.safeParse(assertion.equals).success) ||
      (item.kind === 'header' && typeof assertion.equals !== 'string')
    ) {
      return { ok: false, reason: 'invalid-expected-value' };
    }
  }
  return { ok: true, value: result.data };
}

/** Fixed key order; retain selection array order. Hash UTF-8 bytes with SHA-256. */
export function canonicalHttpObservation(input: HttpRegressionObservation): string {
  return JSON.stringify({
    selections: input.selections.map(({ id, kind, value }) => ({ id, kind, value })),
  });
}

/** Fixed key order; assertion order is part of the evidence identity. */
export function canonicalHttpAssertions(assertions: HttpRegressionCase['assertions']): string {
  return JSON.stringify(assertions.map(({ selectionId, equals }) => ({ selectionId, equals })));
}

/**
 * Lowercase SHA-256 hex of the UTF-8 canonical observation: the case's
 * `observationDigest`. WebCrypto, so desktop, web and CLI compute the same value.
 */
export function httpObservationDigest(input: HttpRegressionObservation): Promise<string> {
  return sha256Hex(canonicalHttpObservation(input));
}

/** Lowercase SHA-256 hex of the UTF-8 canonical assertions: the report's `assertionDigest`. */
export function httpAssertionsDigest(
  assertions: HttpRegressionCase['assertions']
): Promise<string> {
  return sha256Hex(canonicalHttpAssertions(assertions));
}

export type HttpRegressionAssertionResult = {
  index: number;
  verdict: 'pass' | 'assertion-failed';
  reason: 'exact-match' | 'value-mismatch';
};

/** Compare only selections already validated by the case parser and integrity check. */
export function evaluateHttpRegressionCase(
  regressionCase: HttpRegressionCase
): HttpRegressionAssertionResult[] {
  const values = new Map(regressionCase.observation.selections.map(({ id, value }) => [id, value]));
  return regressionCase.assertions.map(({ selectionId, equals }, index) =>
    values.get(selectionId) === equals
      ? { index, verdict: 'pass', reason: 'exact-match' }
      : { index, verdict: 'assertion-failed', reason: 'value-mismatch' }
  );
}
