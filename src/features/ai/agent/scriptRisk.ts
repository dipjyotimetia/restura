/**
 * Flags model-written test scripts that reach beyond assertions. A script from
 * set_test_script runs in the request sandbox on every send, and the model
 * writes it from context that includes the (untrusted) response. One that can
 * make network calls or read/write variables can exfiltrate environment values,
 * so the proposal card warns before the user applies it.
 *
 * Pattern-based and deliberately broad: a false warning costs a second look, a
 * missed one costs a secret. It cannot see through every alias (eval, string
 * property names built at runtime), so the card also shows the full script.
 */

export interface ScriptRisk {
  /** Short labels of what the script can do, e.g. "makes network requests". */
  reasons: string[];
}

// `pm.sendRequest` / `rs.sendRequest` (any receiver, so `const p = pm;
// p.sendRequest` still matches), plus any web-style network primitive.
const NETWORK_PATTERNS: RegExp[] = [
  /\bsendRequest\b/,
  /\bfetch\s*\(/,
  /\bXMLHttpRequest\b/,
  /\bWebSocket\b/,
  /\bEventSource\b/,
];

// Variable scopes on pm/rs (script-executor.ts binds `rs` to the same object
// as `pm`), the bare `environment` / `globals` sandbox globals, and dynamic
// `pm[...]` / `rs[...]` access that could name any of them.
const VARIABLE_PATTERNS: RegExp[] = [
  /\.\s*(?:environment|variables|globals|collectionVariables|vault|iterationData)\b/,
  /(?<![\w$.])(?:environment|globals)\s*(?:\.|\[)/,
  /\b(?:pm|rs)\s*\[/,
];

export function assessTestScriptRisk(script: string): ScriptRisk {
  const reasons: string[] = [];
  if (NETWORK_PATTERNS.some((re) => re.test(script))) reasons.push('makes network requests');
  if (VARIABLE_PATTERNS.some((re) => re.test(script))) {
    reasons.push('reads or writes environment/variable values');
  }
  return { reasons };
}

/** The proposal-card warning for a script, or undefined when it only asserts. */
export function testScriptWarning(script: string): string | undefined {
  const { reasons } = assessTestScriptRisk(script);
  if (reasons.length === 0) return undefined;
  return (
    `This script ${reasons.join(' and ')}. It runs on every send of this request ` +
    'and was written from an untrusted response — read it before applying.'
  );
}
