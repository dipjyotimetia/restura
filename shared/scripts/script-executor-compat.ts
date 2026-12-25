/**
 * The parts of the Postman script surface written in JavaScript inside the
 * sandbox: `console`, timers, `pm.execution`, the visualizer and the legacy
 * globals. Each `install…` needs `pm` (and `pm.test`) to be bound already,
 * except the console.
 */
import type { QuickJSContext, QuickJSHandle } from 'quickjs-emscripten';
import { buildKvNamespace, writeOwnKey } from './script-executor-namespaces';
import { makeJSValue } from './script-executor-values';

/** Run trusted setup source; the message when it failed. */
function evalSetup(vm: QuickJSContext, source: string): string | undefined {
  const result = vm.evalCode(source);
  if (!result.error) {
    result.value.dispose();
    return undefined;
  }
  const { message } = vm.dump(result.error) as { message?: unknown };
  result.error.dispose();
  return String(message);
}

/**
 * Values are turned into text inside the sandbox: on the way out through JSON,
 * NaN would read `null` and a Map `{}`.
 */
const CONSOLE_SOURCE = `(function () {
  var write = globalThis.__rs_consoleWrite;
  delete globalThis.__rs_consoleWrite;
  var stringifyJson = JSON.stringify, from = Array.from, str = String, now = Date.now;
  function special(v) {
    var t = typeof v;
    if (t === 'number') return v !== v || v === Infinity || v === -Infinity ? str(v) : undefined;
    if (t === 'bigint') return str(v) + 'n';
    if (t === 'symbol' || t === 'function') return str(v);
    if (t !== 'object' || v === null) return undefined;
    if (v instanceof RegExp) return str(v);
    if (v instanceof Map) return 'Map(' + v.size + ') ' + json(from(v));
    if (v instanceof Set) return 'Set(' + v.size + ') ' + json(from(v));
    if (v instanceof WeakMap || v instanceof WeakSet || v instanceof Promise) return str(v);
    if (v instanceof Error) return (v.name || 'Error') + ': ' + v.message;
    return undefined;
  }
  function json(value, indent) {
    var above = [];
    return stringifyJson(value, function (key, v) {
      if (v === undefined && key !== '') return 'undefined';
      var text = special(v);
      if (text !== undefined) return text;
      if (typeof v !== 'object' || v === null) return v;
      while (above.length && above[above.length - 1] !== this) above.pop();
      if (above.indexOf(v) !== -1) return '[Circular]';
      above.push(v);
      return v;
    }, indent);
  }
  function inspect(v) {
    if (typeof v === 'string') return v;
    if (v === 0 && 1 / v < 0) return '-0';
    if (typeof v !== 'object' || v === null) return special(v) || str(v);
    if (v instanceof Date) return isNaN(v) ? 'Invalid Date' : v.toISOString();
    if (v instanceof Error) return special(v) + (v.stack ? '\\n' + str(v.stack).trimEnd() : '');
    var text = special(v);
    if (text !== undefined) return text;
    try {
      return json(v, 2);
    } catch (e) {
      return str(v);
    }
  }
  function line(type) {
    return function () {
      var out = '';
      for (var i = 0; i < arguments.length; i++) out += (i ? ' ' : '') + inspect(arguments[i]);
      write(type, out);
    };
  }
  var log = line('log'), info = line('info'), error = line('error');
  var started = {}, counts = {};
  function label(name) { return name === undefined ? 'default' : str(name); }
  function elapsed(name) {
    var at = started[label(name)];
    if (at !== undefined) log(label(name) + ': ' + (now() - at) + ' ms');
  }
  function nothing() {}
  globalThis.console = {
    log: log, info: info, warn: line('warn'), error: error,
    debug: log, dir: log, table: log, trace: log, group: log, groupCollapsed: log,
    groupEnd: nothing, clear: nothing,
    assert: function (ok) {
      if (ok) return;
      var rest = from(arguments).slice(1);
      line('warn').apply(undefined, ['Assertion failed' + (rest.length ? ':' : '')].concat(rest));
    },
    count: function (name) {
      counts[label(name)] = (counts[label(name)] || 0) + 1;
      log(label(name) + ': ' + counts[label(name)]);
    },
    countReset: function (name) { delete counts[label(name)]; },
    time: function (name) { started[label(name)] = now(); },
    timeLog: elapsed,
    timeEnd: function (name) { elapsed(name); delete started[label(name)]; },
  };
})();`;

export function installConsole(
  vm: QuickJSContext,
  write: (type: 'log' | 'error' | 'warn' | 'info', message: string) => void
): string | undefined {
  const fn = vm.newFunction('write', (typeHandle, textHandle) => {
    write(vm.getString(typeHandle) as 'log', vm.getString(textHandle));
  });
  vm.setProp(vm.global, '__rs_consoleWrite', fn);
  fn.dispose();
  return evalSetup(vm, CONSOLE_SOURCE);
}

/**
 * `pm.iterationData`: the row as the data file has it, so a number in a JSON file
 * is a number here (`{{var}}` stays text). Same methods as the variable scopes,
 * plus Postman's `toObject()`.
 */
export function bindIterationData(
  vm: QuickJSContext,
  pmObj: QuickJSHandle,
  row: Record<string, unknown>
): void {
  // `set` stores text, like every scope; only reads are typed.
  const namespace = buildKvNamespace(vm, row as Record<string, string>);
  const get = vm.newFunction('get', (keyHandle) => {
    const key = vm.getString(keyHandle);
    return Object.hasOwn(row, key) ? makeJSValue(vm, row[key]) : vm.undefined;
  });
  const toObject = vm.newFunction('toObject', () => makeJSValue(vm, { ...row }));
  vm.setProp(namespace, 'get', get);
  vm.setProp(namespace, 'toObject', toObject);
  vm.setProp(pmObj, 'iterationData', namespace);
  get.dispose();
  toObject.dispose();
  namespace.dispose();
}

const TIMERS_SOURCE = `(function () {
  var sleep = globalThis.__rs_sleep, wake = globalThis.__rs_wake;
  var report = globalThis.__rs_reportTimerError;
  delete globalThis.__rs_sleep;
  delete globalThis.__rs_wake;
  delete globalThis.__rs_reportTimerError;
  var live = {}, last = 0;
  function start(fn, delay, args, every) {
    if (typeof fn !== 'function') throw new TypeError('The timer callback must be a function');
    var id = ++last;
    live[id] = true;
    function wait() {
      sleep(Number(delay) || 0, id).then(function () {
        if (!live[id]) return;
        if (!every) delete live[id];
        try {
          fn.apply(undefined, args);
        } catch (e) {
          report(e);
        }
        if (every && live[id]) wait();
      });
    }
    wait();
    return id;
  }
  function stop(id) {
    if (!live[id]) return;
    delete live[id];
    wake(id);
  }
  globalThis.setTimeout = function (fn, ms) {
    return start(fn, ms, Array.prototype.slice.call(arguments, 2), false);
  };
  globalThis.setInterval = function (fn, ms) {
    return start(fn, ms, Array.prototype.slice.call(arguments, 2), true);
  };
  globalThis.setImmediate = function (fn) {
    return start(fn, 0, Array.prototype.slice.call(arguments, 1), false);
  };
  globalThis.clearTimeout = globalThis.clearInterval = globalThis.clearImmediate = stop;
})();`;

/**
 * `setTimeout` and its family. `sleep` returns a sandbox promise the eval waits
 * for, so timers run inside the script's time limit.
 */
export function installTimers(
  vm: QuickJSContext,
  host: {
    sleep: (ms: number, id: number) => QuickJSHandle;
    wake: (id: number) => void;
    onError: (error: QuickJSHandle) => void;
  }
): string | undefined {
  const sleep = vm.newFunction('sleep', (msHandle, idHandle) =>
    host.sleep(vm.getNumber(msHandle), vm.getNumber(idHandle))
  );
  const wake = vm.newFunction('wake', (idHandle) => host.wake(vm.getNumber(idHandle)));
  const report = vm.newFunction('report', (errorHandle) => host.onError(errorHandle));
  vm.setProp(vm.global, '__rs_sleep', sleep);
  vm.setProp(vm.global, '__rs_wake', wake);
  vm.setProp(vm.global, '__rs_reportTimerError', report);
  sleep.dispose();
  wake.dispose();
  report.dispose();
  return evalSetup(vm, TIMERS_SOURCE);
}

/** `scope.replaceIn(text)` for the namespaces under `pm` that have it in Postman. */
export function bindReplaceIn(
  vm: QuickJSContext,
  pmObj: QuickJSHandle,
  resolvers: Record<string, (text: string) => string>
): void {
  for (const [name, resolve] of Object.entries(resolvers)) {
    const namespace = vm.getProp(pmObj, name);
    const fn = vm.newFunction('replaceIn', (textHandle) => {
      if (vm.typeof(textHandle) !== 'string') return textHandle.dup();
      return vm.newString(resolve(vm.getString(textHandle)));
    });
    vm.setProp(namespace, 'replaceIn', fn);
    fn.dispose();
    namespace.dispose();
  }
}

/** Fill in a data row under its own keys only (`__proto__` included). */
export function ownRow(row: Record<string, unknown> | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row ?? {})) writeOwnKey(out, key, value);
  return out;
}

/**
 * `pm.execution` flow control and `pm.visualizer` write to per-eval sentinels the
 * executor reads back. The rest is the API that came before `pm.*`: old Postman
 * collections still use it, new scripts should not.
 */
const LEGACY_SOURCE = `
  pm.execution = pm.execution || {};
  pm.execution.setNextRequest = function (name) {
    globalThis.__pm_execution_state__ = globalThis.__pm_execution_state__ || {};
    globalThis.__pm_execution_state__.nextRequest = (name === null || name === undefined)
      ? null
      : String(name);
  };
  pm.execution.skipRequest = function () {
    globalThis.__pm_execution_state__ = globalThis.__pm_execution_state__ || {};
    globalThis.__pm_execution_state__.skipRequested = true;
  };
  // pm.visualizer.set captured per eval; surfaced on ScriptResult.visualization.
  pm.visualizer = {
    set: function (template, data) {
      globalThis.__pm_visualization__ = {
        template: String(template == null ? '' : template),
        data: data,
      };
    },
    clear: function () { globalThis.__pm_visualization__ = undefined; },
  };
  pm.test.skip = function (name) { pm.test(name); };

  globalThis.postman = {
    setEnvironmentVariable: function (key, value) { pm.environment.set(key, value); },
    getEnvironmentVariable: function (key) { return pm.environment.get(key); },
    clearEnvironmentVariable: function (key) { pm.environment.unset(key); },
    setGlobalVariable: function (key, value) { pm.globals.set(key, value); },
    getGlobalVariable: function (key) { return pm.globals.get(key); },
    clearGlobalVariable: function (key) { pm.globals.unset(key); },
    setNextRequest: function (name) { pm.execution.setNextRequest(name); },
    getResponseHeader: function (name) {
      return typeof response === 'undefined' ? undefined : pm.response.headers.get(name);
    },
  };

  // Every assignment to tests["label"] records a pass/fail test with that label.
  globalThis.tests = new Proxy({}, {
    set: function (target, prop, value) {
      var label = String(prop);
      var ok = Boolean(value);
      pm.test(label, function () {
        if (!ok) {
          var err = new Error('Test failed: ' + label);
          err.name = 'AssertionError';
          throw err;
        }
      });
      target[prop] = value;
      return true;
    },
  });

  // The response as plain globals. A script that declares or assigns one of these
  // names keeps its own value.
  (function (globals) {
    Object.keys(globals).forEach(function (name) {
      Object.defineProperty(globalThis, name, {
        configurable: true,
        get: function () {
          return typeof response === 'undefined' ? undefined : globals[name](response);
        },
        set: function (value) {
          Object.defineProperty(globalThis, name, {
            configurable: true, enumerable: true, writable: true, value: value,
          });
        },
      });
    });
  })({
    responseCode: function (res) {
      return { code: res.status, name: res.statusText, detail: res.statusText };
    },
    responseBody: function (res) { return res.body; },
    responseTime: function (res) { return res.time; },
    responseHeaders: function (res) { return res.headers; },
  });
  // Old test snippets read responseBody.has('text').
  Object.defineProperty(String.prototype, 'has', {
    configurable: true, writable: true,
    value: function (text) { return this.indexOf(text) !== -1; },
  });
`;

export function installLegacyApi(vm: QuickJSContext): string | undefined {
  return evalSetup(vm, LEGACY_SOURCE);
}
