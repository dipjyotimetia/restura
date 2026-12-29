/** `{{login.response.body.$.token}}`: a value from the last response to an earlier request. */

export interface HttpFileReference {
  /** The `# @name` of the request. */
  request: string;
  part: 'body' | 'headers';
  /** A header's name, `*` for the whole body, or the steps into a JSON body. */
  path: string | Array<string | number>;
}

const REFERENCE = /^([\w-]+)\.(request|response)\.(body|headers)(?:\.(.*))?$/;
const STEP = /\.([^.[\]\s'"*?@()]+)|\[(\d+)\]|\[\s*'([^']*)'\s*\]|\[\s*"([^"]*)"\s*\]/y;

/** Undefined when `token` is no reference; `error` when it is one that can't be read. */
export function parseHttpFileReference(
  token: string
): { reference: HttpFileReference } | { error: string } | undefined {
  const [, request, side, part, path = ''] = REFERENCE.exec(token) ?? [];
  if (!request) return undefined;
  if (side === 'request') return { error: `{{${token}}}: only the response can be read` };
  if (part === 'headers') {
    return path
      ? { reference: { request, part, path } }
      : { error: `{{${token}}} names no header` };
  }
  if (path === '*') return { reference: { request, part: 'body', path } };
  const steps = jsonSteps(path.replace(/^asJson\./, ''));
  return steps
    ? { reference: { request, part: 'body', path: steps } }
    : { error: `{{${token}}}: only $, .name, ['name'], [0] and * can be read from a body` };
}

function jsonSteps(path: string): Array<string | number> | undefined {
  if (path === '' || path.startsWith('/')) return undefined;
  // The REST Client's own docs also leave the `$.` out.
  const text = path.startsWith('$') ? path.slice(1) : `.${path}`;
  const steps: Array<string | number> = [];
  const matcher = new RegExp(STEP);
  while (matcher.lastIndex < text.length) {
    const match = matcher.exec(text);
    if (!match) return undefined;
    steps.push(
      match[2] === undefined ? (match[1] ?? match[3] ?? match[4] ?? '') : Number(match[2])
    );
  }
  return steps;
}

export interface HttpFileResponse {
  status: number;
  headers: Readonly<Record<string, string>>;
  body: string;
  /** Set when `body` is base64: the reply was no text. */
  binary?: boolean;
}

/** The value as the editors put it in, or undefined when the response has none. */
export function readHttpFileReference(
  { part, path }: HttpFileReference,
  response: HttpFileResponse
): string | undefined {
  if (part === 'headers') {
    const wanted = String(path).toLowerCase();
    const found = Object.entries(response.headers).find(([name]) => name.toLowerCase() === wanted);
    return found?.[1] || undefined;
  }
  if (response.binary) return undefined;
  if (typeof path === 'string') return response.body || undefined;
  let value: unknown;
  try {
    value = JSON.parse(response.body);
  } catch {
    return undefined;
  }
  for (const step of path) {
    if (typeof value !== 'object' || value === null || !Object.hasOwn(value, step))
      return undefined;
    value = (value as Record<string | number, unknown>)[step];
  }
  if (value === undefined || value === null) return undefined;
  return typeof value === 'string' ? value || undefined : JSON.stringify(value);
}
