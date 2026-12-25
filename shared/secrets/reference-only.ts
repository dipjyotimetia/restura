/**
 * What tells a pointer to a secret from the secret itself. Leaf module: every
 * redactor (files, exports, sync, history, agent output) uses this one rule.
 */
const SCHEMES = 'bearer|basic|token|digest|apikey|api-key|jwt|oauth|negotiate|ssws';

/**
 * A value made only of `{{name}}` references, `:` and whitespace, optionally after
 * one auth scheme word (`Bearer {{token}}`). Names follow `shared/variables/tokens.ts`
 * (`{{my key}}`, no line break, not blank). Any other literal character fails it.
 */
export const REFERENCE_ONLY_VALUE = new RegExp(
  `^\\s*(?:(?:${SCHEMES})\\s+)?(?:\\{\\{(?!\\s*\\}\\})[^{}\\r\\n\\u2028\\u2029]+\\}\\}[\\s:]*)+$`,
  'i'
);

/** Only `{{variable}}` references: it says where a secret is, and holds none. */
export function isReferenceOnly(value: unknown): value is string {
  return typeof value === 'string' && REFERENCE_ONLY_VALUE.test(value);
}

/** Anything in a credential field that is not a reference. Fails closed on a number or object. */
export function isLiteralValue(value: unknown): boolean {
  return value !== '' && value !== undefined && value !== null && !isReferenceOnly(value);
}

/** {@link isLiteralValue} for untyped documents, where only a string can be a credential. */
export function isLiteralText(value: unknown): value is string {
  return typeof value === 'string' && value !== '' && !isReferenceOnly(value);
}
