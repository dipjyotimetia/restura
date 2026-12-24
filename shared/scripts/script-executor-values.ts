import {
  combineSetCookieHeader,
  type ParsedSetCookie,
  parseResponseSetCookies,
  responseSetCookies,
} from '@shared/protocol/set-cookie';
import type { QuickJSContext, QuickJSHandle } from 'quickjs-emscripten';
import type { PmSendRequestInput } from './script-executor-types';

/**
 * A `pm.sendRequest` header input as a flat map: a `{ name: value }` object,
 * or Postman's list form `[{ key, value, disabled }]` (disabled rows and rows
 * without a key are dropped). Values are strings.
 */
export function sendRequestHeaderMap(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (Array.isArray(raw)) {
    for (const row of raw) {
      if (!row || typeof row !== 'object') continue;
      const { key, value, disabled } = row as {
        key?: unknown;
        value?: unknown;
        disabled?: unknown;
      };
      if (disabled === true || typeof key !== 'string' || key === '') continue;
      out[key] = value === undefined || value === null ? '' : String(value);
    }
    return out;
  }
  if (raw && typeof raw === 'object') {
    for (const [key, value] of Object.entries(raw)) {
      if (value === undefined || value === null) continue;
      out[key] = typeof value === 'string' ? value : String(value);
    }
  }
  return out;
}

/** Normalize the two `pm.sendRequest` input forms accepted by Postman. */
export function normalizeSendRequestInput(input: unknown): PmSendRequestInput {
  if (typeof input === 'string') return { url: input, method: 'GET' };
  if (input && typeof input === 'object') {
    const request = input as Record<string, unknown>;
    const headers = sendRequestHeaderMap(
      request.header && typeof request.header === 'object' ? request.header : request.headers
    );
    return {
      url: typeof request.url === 'string' ? request.url : '',
      method: typeof request.method === 'string' ? request.method : 'GET',
      headers,
      body: request.body,
    };
  }
  return { url: '', method: 'GET' };
}

/** Convert a native value into an owned QuickJS handle. */
export function makeJSValue(vm: QuickJSContext, value: unknown): QuickJSHandle {
  if (value === undefined) return vm.undefined;
  if (value === null) return vm.null;
  if (typeof value === 'boolean') return value ? vm.true : vm.false;
  if (typeof value === 'number') return vm.newNumber(value);
  if (typeof value === 'string') return vm.newString(value);
  if (Array.isArray(value)) {
    const array = vm.newArray();
    value.forEach((item, index) => {
      const handle = makeJSValue(vm, item);
      vm.setProp(array, index, handle);
      handle.dispose();
    });
    return array;
  }
  if (typeof value === 'object') {
    const object = vm.newObject();
    for (const [key, item] of Object.entries(value)) {
      const handle = makeJSValue(vm, item);
      vm.setProp(object, key, handle);
      handle.dispose();
    }
    return object;
  }
  return vm.undefined;
}

/**
 * Shape a response (test-script `response` global or a `pm.sendRequest`
 * sub-response) for the sandbox so every harness looks the same (#855):
 * `headers['set-cookie']` is every cookie joined with `", "` (Fetch
 * `Headers.get()` semantics) whether the harness kept the last cookie or a
 * folded list; `setCookies` is the one-per-field list; `cookies` is that list
 * parsed (backs `pm.response.cookies`).
 */
export function sandboxResponse<
  T extends { headers?: Record<string, string>; setCookies?: string[] | undefined },
>(
  response: T
): Omit<T, 'headers' | 'setCookies'> & {
  headers: Record<string, string>;
  setCookies: string[];
  cookies: ParsedSetCookie[];
} {
  const source = { headers: response.headers ?? {}, setCookies: response.setCookies };
  const setCookies = responseSetCookies(source);
  return {
    ...response,
    headers: combineSetCookieHeader(source.headers, setCookies),
    setCookies,
    cookies: parseResponseSetCookies({ headers: {}, setCookies }),
  };
}

/**
 * Largest response body a script can read, counted as the sandbox stores it
 * (one byte a character, two once any character is outside Latin-1). Above it
 * the 64 MB sandbox runs out of memory and hands the script an empty value.
 */
export const SCRIPT_BODY_MAX_BYTES = 48 * 1024 * 1024;

/** Bodies up to this are copied in right away: too small to be worth a getter. */
const EAGER_BODY_CHARS = 1024 * 1024;

const megabytes = (bytes: number): string => (bytes / 1024 / 1024).toFixed(1);

function sandboxBody(vm: QuickJSContext, body: string): QuickJSHandle {
  const bytes = /[^\u0000-\u00ff]/.test(body) ? body.length * 2 : body.length;
  if (bytes > SCRIPT_BODY_MAX_BYTES) {
    throw new Error(
      `The response body is too large for scripts: it needs ${megabytes(bytes)} MB and they can ` +
        `read ${megabytes(SCRIPT_BODY_MAX_BYTES)} MB. Status, headers, time and size are still available.`
    );
  }
  return vm.newString(body);
}

/**
 * The sandbox `response` object. A large body is copied in only when the script
 * reads it, so a script that checks the status never pays for it.
 */
export function makeResponseValue(
  vm: QuickJSContext,
  response: Parameters<typeof sandboxResponse>[0] & { body?: unknown }
): QuickJSHandle {
  const { body, ...rest } = sandboxResponse(response);
  const object = makeJSValue(vm, rest);
  if (typeof body !== 'string' || body.length <= EAGER_BODY_CHARS) {
    const handle = makeJSValue(vm, body);
    vm.setProp(object, 'body', handle);
    handle.dispose();
    return object;
  }
  vm.defineProp(object, 'body', {
    enumerable: true,
    configurable: true,
    get() {
      const value = sandboxBody(vm, body);
      vm.defineProp(this, 'body', { enumerable: true, configurable: true, value });
      return value;
    },
  });
  return object;
}
