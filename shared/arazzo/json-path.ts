/**
 * JSONPath as RFC 9535 writes it, without its function extensions: names,
 * wildcards, indexes, slices, `..` and `?` filters with comparisons, `&&`, `||`,
 * `!` and existence tests. Nothing in a path is ever run as code.
 */
import { isRecord, readKey } from '../object-keys';

type Selector = (node: unknown, root: unknown) => unknown[];
type Segment = { descend: boolean; selectors: Selector[] };
type Query = (current: unknown, root: unknown) => unknown[];
type Test = (current: unknown, root: unknown) => boolean;
/** A comparison side: its value, or `undefined` for a path that found nothing. */
type Side = (current: unknown, root: unknown) => unknown;

export class JsonPathSyntaxError extends Error {}

const childrenOf = (node: unknown): unknown[] =>
  Array.isArray(node) ? node : isRecord(node) ? Object.values(node) : [];

const byName =
  (name: string): Selector =>
  (node) =>
    isRecord(node) && Object.hasOwn(node, name) ? [readKey(node, name)] : [];

const byIndex =
  (index: number): Selector =>
  (node) => {
    if (!Array.isArray(node)) return [];
    const at = index < 0 ? node.length + index : index;
    return at >= 0 && at < node.length ? [node[at]] : [];
  };

function bySlice(start: number | undefined, end: number | undefined, step: number): Selector {
  return (node) => {
    if (!Array.isArray(node) || step === 0) return [];
    const { length } = node;
    const clamp = (value: number, low: number, high: number) =>
      Math.min(Math.max(value < 0 ? length + value : value, low), high);
    const out: unknown[] = [];
    if (step > 0) {
      const last = clamp(end ?? length, 0, length);
      for (let i = clamp(start ?? 0, 0, length); i < last; i += step) out.push(node[i]);
    } else {
      const last = end === undefined ? -1 : clamp(end, -1, length - 1);
      for (let i = clamp(start ?? length - 1, -1, length - 1); i > last; i += step) {
        out.push(node[i]);
      }
    }
    return out;
  };
}

function descendants(node: unknown): unknown[] {
  const out: unknown[] = [];
  const visit = (value: unknown): void => {
    out.push(value);
    for (const child of childrenOf(value)) visit(child);
  };
  visit(node);
  return out;
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item, i) => deepEqual(item, b[i]));
  }
  if (!isRecord(a) || !isRecord(b)) return false;
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => Object.hasOwn(b, key) && deepEqual(readKey(a, key), readKey(b, key)))
  );
}

function compare(operator: string, left: unknown, right: unknown): boolean {
  const less = (a: unknown, b: unknown) =>
    (typeof a === 'number' && typeof b === 'number' && a < b) ||
    (typeof a === 'string' && typeof b === 'string' && a < b);
  switch (operator) {
    case '==':
      return deepEqual(left, right);
    case '!=':
      return !deepEqual(left, right);
    case '<':
      return less(left, right);
    case '>':
      return less(right, left);
    case '<=':
      return less(left, right) || deepEqual(left, right);
    default:
      return less(right, left) || deepEqual(left, right);
  }
}

class PathParser {
  private at = 0;
  private readonly text: string;

  constructor(text: string) {
    this.text = text;
  }

  parse(): Query {
    this.space();
    if (!this.take('$')) this.fail();
    const query = this.segments();
    this.space();
    if (this.at < this.text.length) this.fail();
    return (_, root) => query.run(root, root);
  }

  private fail(): never {
    throw new JsonPathSyntaxError(
      `JSONPath '${this.text}' is not valid at '${this.text.slice(this.at) || 'its end'}'.`
    );
  }

  private match(pattern: RegExp): RegExpExecArray | undefined {
    const sticky = new RegExp(pattern.source, 'y');
    sticky.lastIndex = this.at;
    const found = sticky.exec(this.text);
    if (!found) return undefined;
    this.at += found[0].length;
    return found;
  }

  private take(text: string): boolean {
    if (!this.text.startsWith(text, this.at)) return false;
    this.at += text.length;
    return true;
  }

  private space(): void {
    this.match(/[ \t\n\r]*/);
  }

  private segments(): { run: Query; singular: boolean } {
    const segments: Segment[] = [];
    let singular = true;
    for (;;) {
      const before = this.at;
      this.space();
      const descend = this.take('..');
      if (descend || this.take('.')) {
        if (descend && this.take('[')) segments.push({ descend, selectors: this.bracket() });
        else if (this.take('*')) segments.push({ descend, selectors: [childrenOf] });
        else {
          const name = this.match(/[A-Za-z_\u0080-\uffff][\w\u0080-\uffff-]*/);
          if (!name) this.fail();
          segments.push({ descend, selectors: [byName(name[0])] });
          if (!descend) continue;
        }
        singular = false;
      } else if (this.take('[')) {
        const start = this.at;
        segments.push({ descend: false, selectors: this.bracket() });
        // One name or one index: at most one value, so it can be compared.
        singular &&= /^\s*(?:-?\d+|"[^"]*"|'[^']*')\s*\]$/.test(this.text.slice(start, this.at));
      } else {
        this.at = before;
        break;
      }
    }
    const run: Query = (current, root) => {
      let nodes: unknown[] = [current];
      for (const { descend, selectors } of segments) {
        const from = descend ? nodes.flatMap(descendants) : nodes;
        nodes = from.flatMap((node) => selectors.flatMap((select) => select(node, root)));
      }
      return nodes;
    };
    return { run, singular };
  }

  private bracket(): Selector[] {
    const selectors: Selector[] = [];
    do {
      this.space();
      selectors.push(this.selector());
      this.space();
    } while (this.take(','));
    if (!this.take(']')) this.fail();
    return selectors;
  }

  private selector(): Selector {
    if (this.take('*')) return childrenOf;
    if (this.take('?')) {
      const test = this.or();
      return (node, root) => childrenOf(node).filter((child) => test(child, root));
    }
    const name = this.quoted();
    if (name !== undefined) return byName(name);
    const slice = this.match(/(-?\d+)?\s*:\s*(-?\d+)?(?:\s*:\s*(-?\d+)?)?/);
    if (slice) {
      const bound = (text: string | undefined) => (text === undefined ? undefined : Number(text));
      return bySlice(bound(slice[1]), bound(slice[2]), bound(slice[3]) ?? 1);
    }
    const index = this.match(/-?\d+/);
    return index ? byIndex(Number(index[0])) : this.fail();
  }

  private quoted(): string | undefined {
    const found = this.match(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/);
    if (!found) return undefined;
    const [text] = found;
    const json =
      text[0] === '"'
        ? text
        : `"${text
            .slice(1, -1)
            .replace(/\\'/g, "'")
            .replace(/(?<!\\)"/g, '\\"')}"`;
    try {
      return JSON.parse(json) as string;
    } catch {
      return this.fail();
    }
  }

  private or(): Test {
    const tests = [this.and()];
    while (this.operator('||')) tests.push(this.and());
    return (current, root) => tests.some((test) => test(current, root));
  }

  private and(): Test {
    const tests = [this.basic()];
    while (this.operator('&&')) tests.push(this.basic());
    return (current, root) => tests.every((test) => test(current, root));
  }

  private operator(text: string): boolean {
    this.space();
    return this.take(text);
  }

  private basic(): Test {
    this.space();
    if (this.take('!')) {
      const test = this.basic();
      return (current, root) => !test(current, root);
    }
    if (this.take('(')) {
      const test = this.or();
      if (!this.operator(')')) this.fail();
      return test;
    }
    const left = this.side();
    this.space();
    const operator = this.match(/==|!=|<=|>=|<|>/)?.[0];
    if (!operator) {
      if (!left.exists) this.fail();
      return left.exists;
    }
    const right = this.side();
    if (!left.value || !right.value) this.fail();
    const [a, b] = [left.value, right.value];
    return (current, root) => compare(operator, a(current, root), b(current, root));
  }

  private side(): { value?: Side; exists?: Test } {
    this.space();
    const start = this.match(/[@$]/)?.[0];
    if (start) {
      const { run, singular } = this.segments();
      const query: Query = (current, root) => run(start === '@' ? current : root, root);
      return {
        exists: (current, root) => query(current, root).length > 0,
        ...(singular ? { value: (current, root) => query(current, root)[0] } : {}),
      };
    }
    const text = this.quoted();
    if (text !== undefined) return { value: () => text };
    const literal = this.match(/-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|(?:true|false|null)\b/);
    if (!literal) this.fail();
    const value: unknown = JSON.parse(literal[0]);
    return { value: () => value };
  }
}

/** The values `path` finds in `json`. Throws {@link JsonPathSyntaxError} on a path outside the RFC. */
export function findJsonPath(json: unknown, path: string): unknown[] {
  return new PathParser(path).parse()(json, json);
}

/** Why `path` is not RFC 9535 (its function extensions count as such), or undefined. */
export function jsonPathProblem(path: string): string | undefined {
  try {
    new PathParser(path).parse();
    return undefined;
  } catch (error) {
    return (error as Error).message;
  }
}
