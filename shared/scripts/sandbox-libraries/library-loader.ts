import type { QuickJSContext } from 'quickjs-emscripten';
import { buildRequireShimSource, type SandboxLibraryBundle } from './index';

/** Libraries a script reaches without naming them: `pm.expect` is chai's. */
const IMPLIED_BY: Record<string, RegExp> = { chai: /expect/ };

/**
 * Puts the Postman-compatible libraries into one QuickJS context, each only when
 * a script needs it: evaluating all of them (2 MB) blocks the host for a third
 * of a second, and most scripts use none.
 *
 * `preload()` evaluates the ones a script names before that script runs, while
 * the globals are untouched and its own time budget is not ticking. A name computed at
 * run time (`require('lo' + 'dash')`) falls back to loading inside `require()`.
 */
export class SandboxLibraryLoader {
  private readonly pending: Map<string, string>;
  private readonly vm: QuickJSContext;
  private readonly bundle: SandboxLibraryBundle;
  private readonly onError: (message: string) => void;

  constructor(
    vm: QuickJSContext,
    bundle: SandboxLibraryBundle,
    onError: (message: string) => void
  ) {
    this.vm = vm;
    this.bundle = bundle;
    this.onError = onError;
    this.pending = new Map(
      Object.entries(bundle.sources).filter(([, src]) => src && !src.startsWith('/* not bundled'))
    );
  }

  /**
   * Evaluate the prelude (Node-shim globals, `atob` / `btoa`) and the `require()`
   * shim. `untimed` runs a load that happens while the script is on the clock.
   */
  install(untimed: (load: () => void) => void): void {
    this.evalSegment('sandbox-prelude', this.bundle.prelude);
    const load = this.vm.newFunction('loadLibrary', (nameHandle) => {
      const name = this.vm.getString(nameHandle);
      untimed(() => this.load(name));
    });
    this.vm.setProp(this.vm.global, '__rs_loadLibrary', load);
    load.dispose();
    this.evalSegment('require-shim', buildRequireShimSource(this.bundle.globalNames));
  }

  /** Load every library `script` may use, going by the names it contains. */
  preload(script: string): void {
    for (const name of [...this.pending.keys()]) {
      if (script.includes(name) || IMPLIED_BY[name]?.test(script)) this.load(name);
    }
  }

  /** Evaluate one library's IIFE; a broken one is reported and leaves the rest usable. */
  private load(name: string): void {
    const source = this.pending.get(name);
    if (source === undefined) return;
    this.pending.delete(name);
    this.evalSegment(`sandbox-lib:${name}`, source);
  }

  private evalSegment(label: string, source: string): void {
    const result = this.vm.evalCode(source);
    if (!result.error) {
      result.value.dispose();
      return;
    }
    const dump = this.vm.dump(result.error);
    result.error.dispose();
    this.onError(`[${label}] ${typeof dump === 'string' ? dump : JSON.stringify(dump)}`);
  }
}
