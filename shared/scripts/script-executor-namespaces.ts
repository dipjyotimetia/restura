import type { QuickJSContext, QuickJSHandle } from 'quickjs-emscripten';
import type { PmCookieAdapter, PmCookieRecord } from './script-executor-types';
import { makeJSValue } from './script-executor-values';

/** True when `store` holds `key` itself (never an inherited `constructor` / `toString`). */
export function hasOwnKey(store: object, key: string): boolean {
  return Object.hasOwn(store, key);
}

/** Read `key` from `store`, ignoring inherited object properties. */
export function readOwnKey(store: Record<string, string>, key: string): string | undefined {
  return Object.hasOwn(store, key) ? store[key] : undefined;
}

/** Write `key` as an own data property (`__proto__` included, never the prototype). */
export function writeOwnKey<T>(store: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(store, key, {
    value,
    writable: true,
    enumerable: true,
    configurable: true,
  });
}

/**
 * The string a variable `set` stores. Scopes hold strings (they persist and
 * substitute as text): a string is kept, an object or array is stored as
 * JSON, `undefined` as `""` (the variable exists but is empty, as Postman
 * substitutes it), anything else as `String(value)`.
 */
export function variableValueFromHandle(
  vm: QuickJSContext,
  handle: QuickJSHandle | undefined
): string {
  if (handle === undefined) return '';
  const type = vm.typeof(handle);
  if (type === 'string') return vm.getString(handle);
  if (type === 'undefined') return '';
  if (type === 'object') {
    const value = vm.dump(handle) as unknown;
    if (value === null) return 'null';
    try {
      return JSON.stringify(value) ?? '';
    } catch {
      return vm.getString(handle);
    }
  }
  return vm.getString(handle);
}

/** Native `get/set/unset/has` closures for a scope; `get` and `has` may be overridden. */
export interface KvNamespaceOptions {
  /** Replaces the plain own-key read (`pm.variables` resolves across scopes). */
  read?: (key: string) => string | undefined;
  /** Called after every `set` / `unset`. */
  onWrite?: (key: string) => void;
}

/** Bind a live string map to the Postman-compatible key-value namespace. */
export function buildKvNamespace(
  vm: QuickJSContext,
  store: Record<string, string>,
  mutations?: Record<string, string | null>,
  options: KvNamespaceOptions = {}
): QuickJSHandle {
  const read = options.read ?? ((key: string) => readOwnKey(store, key));
  const namespace = vm.newObject();
  const get = vm.newFunction('get', (keyHandle) => {
    const value = read(vm.getString(keyHandle));
    return value !== undefined ? vm.newString(value) : vm.undefined;
  });
  const set = vm.newFunction('set', (keyHandle, valueHandle) => {
    const key = vm.getString(keyHandle);
    const value = variableValueFromHandle(vm, valueHandle);
    writeOwnKey(store, key, value);
    if (mutations) writeOwnKey<string | null>(mutations, key, value);
    options.onWrite?.(key);
  });
  const unset = vm.newFunction('unset', (keyHandle) => {
    const key = vm.getString(keyHandle);
    delete store[key];
    if (mutations) writeOwnKey<string | null>(mutations, key, null);
    options.onWrite?.(key);
  });
  const has = vm.newFunction('has', (keyHandle) =>
    read(vm.getString(keyHandle)) !== undefined ? vm.true : vm.false
  );
  vm.setProp(namespace, 'get', get);
  vm.setProp(namespace, 'set', set);
  vm.setProp(namespace, 'unset', unset);
  vm.setProp(namespace, 'has', has);
  get.dispose();
  set.dispose();
  unset.dispose();
  has.dispose();
  return namespace;
}

/**
 * Options for `environment` / `pm.environment`. With an environment `scope`
 * (the host supplied the environment's own values) reads see only that scope,
 * as in Postman; without one they read the merged map. Writes land in the
 * merged map either way (the rest of the request sees them) and are mirrored
 * into the scope.
 */
export function environmentNamespaceOptions(
  merged: Record<string, string>,
  scope: Record<string, string> | undefined,
  onWritten: (key: string) => void
): KvNamespaceOptions {
  return {
    onWrite: (key) => {
      onWritten(key);
      if (!scope) return;
      if (hasOwnKey(merged, key)) writeOwnKey(scope, key, merged[key] as string);
      else delete scope[key];
    },
    ...(scope ? { read: (key: string) => readOwnKey(scope, key) } : {}),
  };
}

/** Bind `pm.cookies`, resolving the URL-scoped adapter when a method runs. */
export function bindPmCookies(
  vm: QuickJSContext,
  pmObject: QuickJSHandle,
  getAdapter: () => PmCookieAdapter | undefined
): void {
  const namespace = vm.newObject();
  const cookiesArrayHandle = (records: PmCookieRecord[]): QuickJSHandle => makeJSValue(vm, records);
  const get = vm.newFunction('get', (nameHandle) => {
    const adapter = getAdapter();
    if (!adapter) return vm.undefined;
    const hit = adapter.forCurrentUrl().find((cookie) => cookie.name === vm.getString(nameHandle));
    return hit ? vm.newString(hit.value) : vm.undefined;
  });
  const has = vm.newFunction('has', (nameHandle) => {
    const adapter = getAdapter();
    if (!adapter) return vm.false;
    return adapter.forCurrentUrl().some((cookie) => cookie.name === vm.getString(nameHandle))
      ? vm.true
      : vm.false;
  });
  const toJSON = vm.newFunction('toJSON', () => {
    const adapter = getAdapter();
    return adapter ? cookiesArrayHandle(adapter.forCurrentUrl()) : vm.newArray();
  });
  const jarHost = buildJarHost(vm, getAdapter, cookiesArrayHandle);
  const jar = wrapPostmanJar(vm, jarHost);
  jarHost.dispose();
  vm.setProp(namespace, 'get', get);
  vm.setProp(namespace, 'has', has);
  vm.setProp(namespace, 'toJSON', toJSON);
  if (jar) {
    vm.setProp(namespace, 'jar', jar);
    jar.dispose();
  }
  get.dispose();
  has.dispose();
  toJSON.dispose();
  vm.setProp(pmObject, 'cookies', namespace);
  namespace.dispose();
}

/** Read a sandbox cookie object (`{ name | key, value, domain, path, … }`). */
function cookieRecordFromHandle(vm: QuickJSContext, handle: QuickJSHandle): PmCookieRecord {
  const raw = vm.dump(handle) as Record<string, unknown> | null;
  const text = (value: unknown): string | undefined =>
    value === undefined || value === null ? undefined : String(value);
  const source = raw !== null && typeof raw === 'object' ? raw : {};
  const record: PmCookieRecord = {
    name: text(source.name ?? source.key) ?? '',
    value: text(source.value) ?? '',
  };
  const domain = text(source.domain);
  const path = text(source.path);
  const expires = text(source.expires);
  if (domain !== undefined) record.domain = domain;
  if (path !== undefined) record.path = path;
  if (expires !== undefined) record.expires = expires;
  if (typeof source.secure === 'boolean') record.secure = source.secure;
  if (typeof source.httpOnly === 'boolean') record.httpOnly = source.httpOnly;
  return record;
}

/** Fixed-signature host methods behind the Postman-shaped jar wrapper. */
function buildJarHost(
  vm: QuickJSContext,
  getAdapter: () => PmCookieAdapter | undefined,
  cookiesArrayHandle: (records: PmCookieRecord[]) => QuickJSHandle
): QuickJSHandle {
  const host = vm.newObject();
  const fns: Array<[string, QuickJSHandle]> = [
    [
      'get',
      vm.newFunction('get', (urlHandle, nameHandle) => {
        const adapter = getAdapter();
        if (!adapter) return vm.undefined;
        const hit = adapter
          .getForUrl(vm.getString(urlHandle))
          .find((cookie) => cookie.name === vm.getString(nameHandle));
        return hit ? vm.newString(hit.value) : vm.undefined;
      }),
    ],
    [
      'getAll',
      vm.newFunction('getAll', (urlHandle) => {
        const adapter = getAdapter();
        return adapter
          ? cookiesArrayHandle(adapter.getForUrl(vm.getString(urlHandle)))
          : vm.newArray();
      }),
    ],
    [
      'set',
      vm.newFunction('set', (urlHandle, cookieHandle) => {
        getAdapter()?.add(vm.getString(urlHandle), cookieRecordFromHandle(vm, cookieHandle));
        return vm.undefined;
      }),
    ],
    [
      'unset',
      vm.newFunction('unset', (urlHandle, nameHandle) => {
        getAdapter()?.unset(vm.getString(urlHandle), vm.getString(nameHandle));
        return vm.undefined;
      }),
    ],
    [
      'clear',
      vm.newFunction('clear', (urlHandle) => {
        getAdapter()?.clear(vm.getString(urlHandle));
        return vm.undefined;
      }),
    ],
  ];
  for (const [name, fn] of fns) {
    vm.setProp(host, name, fn);
    fn.dispose();
  }
  return host;
}

/**
 * `pm.cookies.jar()` with Postman's signatures: get(url, name, cb),
 * getAll(url, cb), set(url, name, value, cb) | set(url, cookieObject, cb),
 * unset(url, name, cb), clear(url, cb). The callback gets `(err, value)` once
 * the operation ran (an error goes to the callback instead of throwing);
 * without one, get/getAll still return their value.
 */
function wrapPostmanJar(vm: QuickJSContext, host: QuickJSHandle): QuickJSHandle | undefined {
  const factory = vm.evalCode(`(function (host) {
    function run(cb, op) {
      var value;
      try {
        value = op();
      } catch (e) {
        if (typeof cb === 'function') { cb(e); return undefined; }
        throw e;
      }
      if (typeof cb === 'function') cb(null, value);
      return value;
    }
    var jar = {
      get: function (url, name, cb) {
        return run(cb, function () { return host.get(String(url), String(name)); });
      },
      getAll: function (url, cb) {
        return run(cb, function () { return host.getAll(String(url)); });
      },
      set: function (url, name, value, cb) {
        var cookie;
        if (name !== null && typeof name === 'object') {
          cb = value;
          cookie = {};
          for (var k in name) {
            if (!Object.prototype.hasOwnProperty.call(name, k)) continue;
            var v = name[k];
            cookie[k] = v instanceof Date ? v.toUTCString() : v;
          }
          if (cookie.name === undefined && cookie.key !== undefined) cookie.name = cookie.key;
        } else {
          cookie = { name: String(name), value: value === undefined || value === null ? '' : String(value) };
        }
        run(cb, function () { host.set(String(url), cookie); return cookie; });
      },
      unset: function (url, name, cb) {
        run(cb, function () { host.unset(String(url), String(name)); });
      },
      clear: function (url, cb) {
        run(cb, function () { host.clear(String(url)); });
      },
    };
    return function () { return jar; };
  })`);
  if (factory.error) {
    factory.error.dispose();
    return undefined;
  }
  const result = vm.callFunction(factory.value, vm.undefined, host);
  factory.value.dispose();
  if (result.error) {
    result.error.dispose();
    return undefined;
  }
  return result.value;
}
