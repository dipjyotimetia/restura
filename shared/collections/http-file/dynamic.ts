/**
 * The `{{$…}}` helpers of a `.http` file. Kept apart from `shared/variables/dynamic.ts`,
 * which knows no arguments and brings in faker.
 */
import { faker } from '@faker-js/faker/locale/en';
import { v4 as uuid } from 'uuid';

/** A value read from outside the file, which has to be allowed by name. */
export interface HttpFileEnvironmentRead {
  source: 'process' | 'dotenv';
  name: string;
}

export type HttpFileHelper =
  | { kind: 'value'; make: () => string }
  | ({ kind: 'environment' } & HttpFileEnvironmentRead)
  | { kind: 'unsupported' };

const INTEGER = String.raw`(-?\d+)`;
const RANDOM_INT = new RegExp(String.raw`^\$randomInt\s+${INTEGER}\s+${INTEGER}$`);
const RANDOM_INTEGER = new RegExp(
  String.raw`^\$random\.integer\(\s*${INTEGER}\s*,\s*${INTEGER}\s*\)$`
);
const PROCESS_ENV = /^\$processEnv\s+([A-Za-z_]\w*)$/;
const ENV = /^\$env\.([A-Za-z_]\w*)$/;
const DOTENV = /^\$dotenv\s+([A-Za-z_][\w.-]*)$/;

const VALUES: Readonly<Record<string, () => string>> = {
  $guid: uuid,
  $uuid: uuid,
  '$random.uuid': uuid,
  $timestamp: () => String(Math.floor(Date.now() / 1000)),
  $isoTimestamp: () => new Date().toISOString(),
  $randomInt: () => String(randomInteger(0, 1000)),
  '$datetime iso8601': () => new Date().toISOString(),
  '$datetime rfc1123': () => new Date().toUTCString(),
};

/** The upper bound is left out, as in both editors. */
function randomInteger(min: number, max: number): number {
  return faker.number.int({ min, max: max - 1 });
}

/** What `name` (a token's name, `$` first) stands for. */
export function httpFileHelper(name: string): HttpFileHelper {
  const text = name.trim().replace(/\s+/g, ' ');
  if (Object.hasOwn(VALUES, text)) return { kind: 'value', make: VALUES[text] as () => string };

  const bounds = RANDOM_INT.exec(text) ?? RANDOM_INTEGER.exec(text);
  if (bounds) {
    const [min, max] = [Number(bounds[1]), Number(bounds[2])];
    return min < max
      ? { kind: 'value', make: () => String(randomInteger(min, max)) }
      : { kind: 'unsupported' };
  }
  const fromProcess = (PROCESS_ENV.exec(text) ?? ENV.exec(text))?.[1];
  if (fromProcess) return { kind: 'environment', source: 'process', name: fromProcess };
  const fromDotenv = DOTENV.exec(text)?.[1];
  if (fromDotenv) return { kind: 'environment', source: 'dotenv', name: fromDotenv };
  return { kind: 'unsupported' };
}

/** The value, or why there is none: not allowed, or not set. */
export type ReadHttpFileEnvironment = (
  read: HttpFileEnvironmentRead
) => { value: string } | { refusal: string };

/** The value for a `$` token at one place of one send; undefined leaves the token. */
export function httpFileHelperValue(
  name: string,
  readEnvironment?: ReadHttpFileEnvironment
): string | undefined {
  const helper = httpFileHelper(name);
  if (helper.kind === 'value') return helper.make();
  const read = helper.kind === 'environment' ? readEnvironment?.(helper) : undefined;
  return read && 'value' in read ? read.value : undefined;
}
