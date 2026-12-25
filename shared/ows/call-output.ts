/**
 * What a bound call leaves in the workflow under its task name, the same in the
 * app and the CLI: one document reads one shape wherever it runs.
 */
import type { ScriptFold } from '../collection-run/verdict';
import { isRecord } from '../object-keys';

export interface OwsCallResponse {
  status: number;
  /** The response body as text (base64 when `bodyEncoding` says so). */
  text: string | undefined;
  bodyEncoding?: 'base64' | undefined;
  headers: Record<string, string | string[]> | undefined;
}

export type OwsCallOutput = {
  status: number;
  headers: Record<string, string | string[]>;
  /** A JSON body parsed, so `${.login.body.token}` reads a field; any other body as text. */
  body: unknown;
  /** The body exactly as received. */
  responseBody: string;
};

/** Outputs are recognised by identity: user data may well have the same fields. */
const callOutputs = new WeakSet<object>();

function parsedBody({ text, bodyEncoding, headers }: OwsCallResponse): unknown {
  if (!text || bodyEncoding === 'base64') return text ?? '';
  const type = Object.entries(headers ?? {}).find(([k]) => k.toLowerCase() === 'content-type')?.[1];
  // A server may mislabel JSON as text/plain; only objects and arrays are taken for it then.
  if (!/[/+]json\b/i.test(String(type ?? '')) && !/^\s*[{[]/.test(text)) return text;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

/** Build a call's output, keeping the host's own fields (`extra`) readable too. */
export function owsCallOutput(response: OwsCallResponse, extra: object = {}): OwsCallOutput {
  const output = {
    ...extra,
    status: response.status,
    headers: response.headers ?? {},
    body: parsedBody(response),
    responseBody: response.text ?? '',
  };
  callOutputs.add(output);
  return output;
}

/**
 * Why a bound call fails its step, or undefined when it passed: no response, or
 * a status outside 2xx. The step then fails, so `try` / `catch` applies.
 */
export function owsCallFailure(call: {
  resourceId: string;
  status: number;
  statusText?: string | undefined;
  /** Set when no response came back. */
  transportError?: string | undefined;
}): string | undefined {
  if (call.transportError !== undefined) return call.transportError || 'The request failed.';
  if (call.status >= 200 && call.status < 300) return undefined;
  const status = [call.status, call.statusText].filter(Boolean).join(' ');
  return `Saved request "${readableResourceId(call.resourceId)}" returned ${status}.`;
}

/**
 * Why a call's scripts fail its step: a script that crashed, or a `pm.test` that
 * failed. Undefined when they ran clean or there were none.
 */
export function owsScriptFailure(
  resourceId: string,
  { assertions, errorText }: Pick<ScriptFold, 'assertions' | 'errorText'>
): string | undefined {
  const failed = assertions.filter((test) => !test.passed && !test.skipped);
  const reasons: string[] = [];
  if (errorText !== undefined) reasons.push(`its script failed: ${errorText}`);
  if (failed.length > 0) {
    const names = failed.map(({ name, error }) => (error ? `${name} (${error})` : name));
    reasons.push(
      `${failed.length} test${failed.length === 1 ? '' : 's'} failed: ${names.join('; ')}`
    );
  }
  if (reasons.length === 0) return undefined;
  return `Saved request "${readableResourceId(resourceId)}": ${reasons.join('. ')}`;
}

function readableResourceId(resourceId: string): string {
  try {
    return decodeURIComponent(resourceId);
  } catch {
    return resourceId;
  }
}

/**
 * Workflow state as `{{variables}}` for a saved request. Objects and arrays
 * (a response body, a loop item) go in as JSON; a call's whole output does not.
 */
export function owsRequestVariables(values: Record<string, unknown>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(values).flatMap(([key, value]) => {
      if (typeof value === 'string') return [[key, value]];
      if (typeof value === 'number' || typeof value === 'boolean') return [[key, String(value)]];
      if (Array.isArray(value) || (isRecord(value) && !callOutputs.has(value))) {
        return [[key, JSON.stringify(value)]];
      }
      return [];
    })
  );
}
