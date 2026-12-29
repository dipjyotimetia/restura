import type { HttpFileVariable } from './types';

/** The `@variables` of a file, by name. One index serves every request in it. */
export class HttpFileVariables {
  /** Steps left for planning all requests: many requests can each use many variables. */
  private steps = 200_000;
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
    if (!same) return undefined;
    // They are in the order of their lines.
    let low = 0;
    let high = same.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if ((same[middle]?.line ?? 0) < line) low = middle + 1;
      else high = middle;
    }
    return same[Math.max(low - 1, 0)];
  }

  takeStep(): boolean {
    this.steps -= 1;
    return this.steps >= 0;
  }
}
