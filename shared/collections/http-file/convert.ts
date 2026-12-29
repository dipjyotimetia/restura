/** A parsed `.http` file as the collection every backend already runs. */
import { v4 as uuid } from 'uuid';
import { base64ToBytes, bytesToBase64 } from '../../protocol/base64';
import type {
  AuthConfig,
  BodyType,
  Collection,
  CollectionItem,
  FormDataItem,
  HttpRequest,
  KeyValue,
} from '../../types';
import { hasVariableToken } from '../../variables/tokens';
import { multipartFormRows, parseMultipartText } from '../multipart-text';
import { authorizationProblem } from './authorization';
import { type HttpFilePlan, planHttpFileRequest } from './plan';
import type { HttpFileBodyPart, HttpFileDocument, HttpFileInclude, HttpFileRequest } from './types';
import { HttpFileVariables } from './variables';

export interface HttpFileCollection {
  collection: Collection;
  /** One for each request, in file order. */
  plans: HttpFilePlan[];
}

/**
 * Never throws. A request that must not be sent has a blocking issue in its plan.
 * `splitQuery` gives the query as rows, to edit in the app. A send keeps it whole: a value
 * can hold more than one parameter.
 */
export function httpFileToCollection(
  doc: HttpFileDocument,
  options: { name: string; splitQuery?: boolean }
): HttpFileCollection {
  const items: CollectionItem[] = [];
  const plans: HttpFilePlan[] = [];
  const allNames = new Set(doc.requests.flatMap((request) => request.refName ?? []));
  /** The nearest request above with each name. */
  const named = new Map<string, HttpFilePlan>();
  const variables = new HttpFileVariables(doc.variables);
  const importLine = doc.issues.find(({ kind }) => kind === 'import')?.line;
  for (const parsed of doc.requests) {
    const { request, issues } = toHttpRequest(parsed, options.splitQuery === true);
    items.push({ id: uuid(), name: request.name, type: 'request', request });
    const authorization = headerValue(request.headers, 'authorization');
    const problem = authorizationProblem(authorization ?? '');
    if (problem) {
      issues.push({
        effect: 'blocks',
        kind: 'authorization',
        line: parsed.lines.request,
        message: problem,
      });
    }
    const plan = planHttpFileRequest(
      request.id,
      { ...parsed, issues: [...parsed.issues, ...issues] },
      sentText(request),
      variables,
      named,
      allNames
    );
    if (importLine !== undefined) plan.importLine = importLine;
    if (authorization !== undefined && !problem) plan.authorization = authorization;
    plans.push(plan);
    if (parsed.refName) named.set(parsed.refName, plan);
  }
  return { collection: { id: uuid(), name: options.name, items }, plans };
}

/** Every text of the request in which a `{{token}}` is replaced. */
function sentText({ url, params, headers, body, auth }: HttpRequest): string[] {
  const rows = [...params, ...headers];
  const credentials =
    auth.type === 'basic' ? auth.basic : auth.type === 'digest' ? auth.digest : {};
  return [
    url,
    ...rows.flatMap(({ key, value }) => [key, value]),
    ...(body.formData ?? []).flatMap(({ type, key, value }) =>
      type === 'text' ? [key, value] : key
    ),
    ...(body.type === 'binary' ? [] : [body.raw ?? '', body.graphqlVariables ?? '']),
    ...Object.values(credentials ?? {}).filter((value) => typeof value === 'string'),
  ];
}

type Issues = HttpFileRequest['issues'];

function toHttpRequest(
  parsed: HttpFileRequest,
  splitQuery: boolean
): { request: HttpRequest; issues: Issues } {
  const issues: Issues = [];
  const line = parsed.lines.request;
  const headers: KeyValue[] = parsed.headers.map(({ name, value }) => row(name, value));
  const fullUrl = absoluteUrl(parsed, headers, issues);
  const { url, params } = splitQuery ? splitUrlAndParams(fullUrl) : { url: fullUrl, params: [] };

  const graphql = takeGraphqlMark(headers) || parsed.method.toUpperCase() === 'GRAPHQL';
  const method = parsed.method.toUpperCase() === 'GRAPHQL' ? 'POST' : parsed.method;
  const body = graphql
    ? graphqlBody(joinText(parsed.body, issues))
    : toBody(parsed.body, headers, line, issues);
  const { pre, test } = parsed.scripts;
  const request: HttpRequest = {
    id: uuid(),
    name: parsed.name,
    type: 'http',
    method,
    url,
    headers,
    params,
    body,
    auth: takeAuth(headers),
    ...(pre ? { preRequestScript: pre } : {}),
    ...(test ? { testScript: test } : {}),
    ...(Object.keys(parsed.settings).length > 0 ? { settings: parsed.settings } : {}),
  };
  return { request, issues };
}

const row = (key: string, value: string): KeyValue => ({ id: uuid(), key, value, enabled: true });

function takeHeader(headers: KeyValue[], name: string): string | undefined {
  const at = headers.findIndex((h) => h.key.toLowerCase() === name);
  return at === -1 ? undefined : headers.splice(at, 1)[0]?.value;
}

const headerValue = (headers: readonly KeyValue[], name: string) =>
  headers.find((h) => h.key.toLowerCase() === name)?.value;

/** `GET /path` with a `Host` header; https for the ports the REST Client takes for it. */
function absoluteUrl({ url, lines }: HttpFileRequest, headers: KeyValue[], issues: Issues): string {
  if (!url.startsWith('/')) return url;
  const host = takeHeader(headers, 'host');
  if (host) return `${/:(?:8?443)$/.test(host) ? 'https' : 'http'}://${host}${url}`;
  issues.push({
    effect: 'blocks',
    kind: 'relative-url',
    line: lines.request,
    message: 'the address has no host, and there is no Host header',
  });
  return url;
}

function splitUrlAndParams(rawUrl: string): { url: string; params: KeyValue[] } {
  const at = rawUrl.indexOf('?');
  if (at === -1) return { url: rawUrl, params: [] };
  const params = rawUrl
    .slice(at + 1)
    .split('&')
    .filter(Boolean)
    .map((pair) => {
      const eq = pair.indexOf('=');
      return eq === -1
        ? { ...row(pair, ''), nameOnly: true }
        : row(pair.slice(0, eq), pair.slice(eq + 1));
    });
  return { url: rawUrl.slice(0, at), params };
}

function takeGraphqlMark(headers: KeyValue[]): boolean {
  if (headerValue(headers, 'x-request-type')?.toLowerCase() !== 'graphql') return false;
  takeHeader(headers, 'x-request-type');
  return true;
}

/** The variables are the JSON object after a blank line; a selection set never starts like one. */
function graphqlBody(text: string): HttpRequest['body'] {
  const split = variablesStart(text);
  const variables = split === undefined ? '' : text.slice(split).trim();
  return {
    type: 'graphql',
    raw: text.slice(0, split).trim(),
    ...(variables ? { graphqlVariables: variables } : {}),
  };
}

function variablesStart(text: string): number | undefined {
  let at = 0;
  let afterBlank = false;
  for (const line of text.split('\n')) {
    const start = at + line.search(/\S/);
    if (start < at) afterBlank = at > 0;
    else if (afterBlank && /^\{(?:\{|\s*["}])/.test(text.slice(start))) return start;
    else afterBlank = false;
    at += line.length + 1;
  }
  return undefined;
}

const isText = (part: HttpFileBodyPart): part is { text: string } => 'text' in part;

function toBody(
  parts: readonly HttpFileBodyPart[],
  headers: KeyValue[],
  line: number,
  issues: Issues
): HttpRequest['body'] {
  const contentType = headerValue(headers, 'content-type') ?? '';
  if (/^multipart\//i.test(contentType) && parts.length > 0) {
    const form = /form-data/i.test(contentType) ? formRows(parts, line, issues) : undefined;
    // The form is built again, under a boundary of its own.
    if (form) {
      takeHeader(headers, 'content-type');
      return { type: 'form-data', formData: form };
    }
    return { type: 'text', raw: `${joinText(parts, issues, crlf)}\r\n` };
  }
  const [only] = parts;
  if (parts.length === 1 && only && !isText(only) && !only.expand && only.content !== undefined) {
    return { type: 'binary', raw: only.content };
  }
  const text = joinText(parts, issues);
  const type = textBodyType(contentType, text);
  if (type === 'none') return { type };
  return {
    type,
    raw:
      type === 'x-www-form-urlencoded'
        ? // Both tools take the line breaks around a form's `&` out.
          text.replace(/\n[ \t]*&/g, '&').replace(/&[ \t]*\n[ \t]*/g, '&')
        : text,
  };
}

const crlf = (text: string) => text.replace(/\r?\n/g, '\r\n');

function textBodyType(contentType: string, text: string): BodyType {
  if (!text) return 'none';
  const type = contentType.toLowerCase();
  if (type.includes('json')) return 'json';
  if (type.includes('xml')) return 'xml';
  if (type.includes('x-www-form-urlencoded')) return 'x-www-form-urlencoded';
  return 'text';
}

/** A file's bytes as text; undefined when they are none, or in an encoding nobody knows. */
function decode({ content = '', encoding = 'utf-8' }: HttpFileInclude): string | undefined {
  try {
    return new TextDecoder(encoding, { fatal: true }).decode(base64ToBytes(content));
  } catch {
    return undefined;
  }
}

/** The body as one text. A file that was not read is left out; the caller reports it. */
function joinText(
  parts: readonly HttpFileBodyPart[],
  issues: Issues,
  lineEnds: (text: string) => string = (text) => text
): string {
  let out = '';
  let skipBreak = false;
  for (const part of parts) {
    if (isText(part)) {
      out += lineEnds(skipBreak ? part.text.replace(/^\n/, '') : part.text);
      skipBreak = false;
      continue;
    }
    skipBreak = part.content === undefined;
    if (!skipBreak) out += includedText(part, issues);
  }
  return out;
}

function includedText(part: HttpFileInclude, issues: Issues): string {
  const text = decode(part);
  if (text === undefined) {
    issues.push(
      includeIssue(
        part,
        `${part.path} is no ${part.encoding ?? 'UTF-8'} text, so it can't be put in here`
      )
    );
  } else if (!part.expand && hasVariableToken(text)) {
    issues.push(
      includeIssue(
        part,
        `${part.path} holds {{…}}, which would be replaced here although "<" sends a file as it is`
      )
    );
  }
  return text ?? '';
}

const includeIssue = (part: HttpFileInclude, message: string) =>
  ({ effect: 'blocks', kind: 'body-file', line: part.line, message }) as const;

/** The parts of a form. Each file stands in the text as a marker until the parts are known. */
function formRows(
  parts: readonly HttpFileBodyPart[],
  line: number,
  issues: Issues
): FormDataItem[] | undefined {
  const files: HttpFileInclude[] = [];
  let text = '';
  let skipBreak = false;
  for (const part of parts) {
    if (isText(part)) {
      text += skipBreak ? part.text.replace(/^\n/, '') : part.text;
      skipBreak = false;
    } else if (part.content === undefined) {
      skipBreak = true;
    } else {
      text += `\uE000${files.push(part) - 1}\uE001`;
    }
  }
  const form = parseMultipartText(`${crlf(text)}\r\n`);
  if (!form) return undefined;
  // A file that was not read is reported by the caller.
  const rows = multipartFormRows(form, () => {});
  return rows.map((base, i) => {
    const { content = '', fileName } = form[i] ?? {};
    if (hasVariableToken(`${base.fileName ?? ''} ${base.contentType ?? ''}`)) {
      issues.push({
        effect: 'blocks',
        kind: 'form-file-variable',
        line,
        message: `variables in the file name or type of the part "${base.key}" can't be replaced`,
      });
    }
    const only = /^\uE000(\d+)\uE001$/.exec(content)?.[1];
    const file = only === undefined ? undefined : files[Number(only)];
    if (file) return fileRow(base, file, issues);
    const inside = /\uE000(\d+)\uE001/.exec(content)?.[1];
    if (inside !== undefined) {
      const at = files[Number(inside)];
      if (at) issues.push(includeIssue(at, 'a form part can hold a file or text, not both'));
    } else if (fileName !== undefined && hasVariableToken(content)) {
      issues.push({
        effect: 'blocks',
        kind: 'form-file-variable',
        line,
        message: `variables inside the file part "${base.key}" can't be replaced`,
      });
    }
    return base;
  });
}

function fileRow(base: FormDataItem, file: HttpFileInclude, issues: Issues): FormDataItem {
  // Without a file name it is a text part; as a file row it would go out with one.
  if (base.type === 'text') return { ...base, value: includedText(file, issues) };
  if (!file.expand) return { ...base, value: file.content ?? '' };
  const text = decode(file);
  if (text === undefined || hasVariableToken(text)) {
    issues.push(
      includeIssue(file, `variables inside ${file.path} can't be replaced in a file part`)
    );
  }
  return { ...base, value: bytesToBase64(new TextEncoder().encode(text ?? '')) };
}

/** `user password` or `user:password`; a `{{var}}` counts as one word. */
const PLAIN_CREDENTIALS =
  /^(basic|digest)\s+((?:\{\{[^{}]*\}\}|[^\s:{}="])+)(?:\s+|:)(\S(?:.*\S)?)$/i;

/** Both tools take the name and password as they are in an Authorization header, and encode them. */
function takeAuth(headers: KeyValue[]): AuthConfig {
  const [, scheme, username, password] =
    PLAIN_CREDENTIALS.exec(headerValue(headers, 'authorization') ?? '') ?? [];
  if (!scheme || !username || !password) return { type: 'none' };
  takeHeader(headers, 'authorization');
  return scheme.toLowerCase() === 'basic'
    ? { type: 'basic', basic: { username, password } }
    : { type: 'digest', digest: { username, password } };
}
