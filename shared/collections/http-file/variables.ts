import type { HttpFileVariable } from './types';

/** The `@variables` of a file, by name. One index serves every request in it. */
export class HttpFileVariables {
  private readonly byName = new Map<string, HttpFileVariable[]>();

  constructor(all: readonly HttpFileVariable[]) {
    for (const variable of all) {
      const same = this.byName.get(variable.name);
      if (same) same.push(variable);
      else this.byName.set(variable.name, [variable]);
    }
  }

  names(): Iterable<string> {
    return this.byName.keys();
  }

  /**
   * Tools disagree about a name that is set twice. The nearest definition above the
   * request is what JetBrains and Visual Studio use; one below counts when there is no
   * other, as in the REST Client.
   */
  get(name: string, line: number): HttpFileVariable | undefined {
    const same = this.byName.get(name);
    return same?.findLast((variable) => variable.line < line) ?? same?.[0];
  }
}
