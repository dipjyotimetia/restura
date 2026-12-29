import { checkHttpMethod } from '../../protocol/http-method';
import type {
  HttpFileBodyPart,
  HttpFileDocument,
  HttpFileIssue,
  HttpFileRequest,
  HttpFileScripts,
  HttpFileVariable,
} from './types';

const SEPARATOR = /^#{3,}(.*)$/;
const COMMENT = /^(?:#|\/\/)/;
/** `# @name login`, `// @no-redirect`; JetBrains also writes `# @name = login`. */
const DIRECTIVE = /^(?:#+|\/{2,})\s*@([\w-]+)(?:\s*=\s*|\s+|$)(.*)$/;
const FILE_VARIABLE = /^@([^\s={}]+)\s*=\s*(.*)$/;
/** An address: no spaces, except inside `{{…}}`. */
const ADDRESS = String.raw`(?:\{\{[^{}]*\}\}|(?!\{\{[^{}]*\}\})\S)+`;
const REQUEST_LINE = new RegExp(String.raw`^([A-Za-z][\w-]*)\s+(${ADDRESS})$`);
/** A request line with no method means GET. It must look like an address, not a word. */
const BARE_URL_LINE = new RegExp(
  String.raw`^(?=https?://|/|\{\{|[\w-]+(?:\.[\w-]+)*[.:/])(${ADDRESS})$`,
  'i'
);
const HTTP_VERSION = /\sHTTP\/\d(?:\.\d)?$/i;
/** The query, or (JetBrains) the path, carried on over the next lines. */
const CONTINUATION = /^(?:\s*[?&]|\s+\/(?!\/))/;
const HEADER_LINE = /^\s*([^:\s][^:]*):\s?(.*)$/;
const INCLUDE = /^<(?:(@)([\w-]*))?\s+(\S.*)$/;
const SCRIPT_OPEN = /^([<>])\s*\{%\s*(.*)$/;
const HANDLER_FILE = /^>\s+(\S.*\.[cm]?[jt]s)$/i;
/** Saved-response links: `<> ./response.json`, `>> ./my out.json`, `>>! out`. */
const RESPONSE_LINK = /^(?:<>|>>!?)\s+(\S.*)$/;
/** A target that can only be a file: it starts like a path, or is one word with an extension. */
const FILE_TARGET = /^(?:[./~\\]|[a-z]:[\\/]|\{\{)|^\S+\.\w+$/i;
const DECLARED = /\b(?:const|let|var)\s+(client|request|response)\b/g;
/** `import other.http`, `run ./other.http`, `run #login` (JetBrains). */
const IMPORT_OR_RUN = /^(import|run)\s+\S/;

/** Written in the method's place by other tools for something that isn't an HTTP request. */
const OTHER_PROTOCOLS: ReadonlySet<string> = new Set([
  'AMQP',
  'EVENTSOURCE',
  'GRAPHQLWS',
  'GRPC',
  'MQTT',
  'RSOCKET',
  'SSE',
  'WEBSOCKET',
  'WS',
  'WSS',
]);

/** Directives that change what happens around a request, not the request. */
const NOTED_DIRECTIVES: ReadonlySet<string> = new Set([
  'connection-timeout',
  'forceref',
  'loop',
  'ref',
  'sleep',
  'timeout',
]);

/** Far above any file written by hand. The editor reads every file in a folder as it opens. */
const MAX_HTTP_FILE_LENGTH = 1024 * 1024;

const withoutVersion = (text: string) => text.replace(HTTP_VERSION, '').trimEnd();

interface Line {
  text: string;
  trimmed: string;
  number: number;
}

export const isHttpFile = (path: string): boolean => /\.(http|rest)$/i.test(path);

/** Never throws: what can't be read becomes an issue with its line. */
export function parseHttpFile(source: string): HttpFileDocument {
  if (source.length > MAX_HTTP_FILE_LENGTH) {
    const message = 'the file is larger than 1 MB, so it is not read';
    return {
      variables: [],
      requests: [],
      issues: [{ effect: 'blocks', kind: 'too-large', line: 1, message }],
    };
  }
  const lines = source
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .map((text, i): Line => ({ text, trimmed: text.trim(), number: i + 1 }));
  const doc: HttpFileDocument = { variables: [], requests: [], issues: [] };

  const starts = lines.flatMap((line, i) => (SEPARATOR.test(line.text) ? [i] : []));
  const first = starts[0] ?? lines.length;
  const before = parseBlock(lines.slice(0, first), undefined, 1, doc);
  if (before) doc.requests.push(before);

  const offset = before ? 2 : 1;
  starts.forEach((start, i) => {
    const title = SEPARATOR.exec(lines[start]?.text ?? '')?.[1]?.trim();
    const block = lines.slice(start, starts[i + 1] ?? lines.length);
    const request = parseBlock(block, title ?? '', i + offset, doc);
    if (request) doc.requests.push(request);
  });

  noteRepeatedNames(doc);
  return doc;
}

function noteRepeatedNames(doc: HttpFileDocument): void {
  const seen = new Set<string>();
  for (const request of doc.requests) {
    if (!request.refName) continue;
    if (seen.has(request.refName)) {
      request.issues.push({
        effect: 'note',
        kind: 'repeated-name',
        line: request.lines.request,
        message: `the name "${request.refName}" is used more than once; a reference means the nearest request above it`,
      });
    }
    seen.add(request.refName);
  }
}

class Cursor {
  private at = 0;
  private readonly lines: readonly Line[];

  constructor(lines: readonly Line[]) {
    this.lines = lines;
  }

  peek(): Line | undefined {
    return this.lines[this.at];
  }

  next(): Line | undefined {
    return this.lines[this.at++];
  }

  /** The text of a `{% … %}` block whose first line was just taken, up to its `%}` or the end. */
  script(opening: string, onNoEnd?: () => void): string {
    const closed = opening.indexOf('%}');
    if (closed !== -1) return opening.slice(0, closed).trim();
    const collected = [opening];
    for (let line = this.next(); line; line = this.next()) {
      const end = line.text.indexOf('%}');
      if (end !== -1) {
        collected.push(line.text.slice(0, end));
        return collected.join('\n').trim();
      }
      collected.push(line.text);
    }
    onNoEnd?.();
    return collected.join('\n').trim();
  }
}

/** What stands above the request line. */
interface Prelude {
  refName?: string;
  settings: HttpFileRequest['settings'];
  scripts: HttpFileScripts;
  issues: HttpFileIssue[];
}

/** `title` is undefined for the lines above the first `###`. */
function parseBlock(
  lines: readonly Line[],
  title: string | undefined,
  index: number,
  doc: HttpFileDocument
): HttpFileRequest | undefined {
  const start = lines[0]?.number ?? 1;
  const end = lines.at(-1)?.number ?? start;
  const cursor = new Cursor(title === undefined ? lines : lines.slice(1));
  const prelude = parsePrelude(cursor, doc);

  const requestLine = cursor.next();
  // A script without an end took in the request line. The request stays, so that a run fails.
  const lost = prelude.issues.find(({ kind }) => kind === 'script-end');
  if (!requestLine && !lost) {
    // A comment-only block still reports what it couldn't do.
    for (const issue of prelude.issues) if (issue.effect === 'blocks') doc.issues.push(issue);
    return undefined;
  }

  const { issues, scripts, settings, refName } = prelude;
  const base = {
    name: refName ?? (title || `Request ${index}`),
    ...(refName !== undefined && /^[\w-]+$/.test(refName) ? { refName } : {}),
    lines: { start, request: requestLine?.number ?? lost?.line ?? start, end },
    scripts,
    settings,
    issues,
  };
  if (!requestLine) return { ...base, method: 'GET', url: '', headers: [], body: [] };
  const target = parseRequestLine(requestLine.trimmed);
  if (!target) {
    issues.push({
      effect: 'blocks',
      kind: 'request-line',
      line: requestLine.number,
      message: 'the request line could not be read',
    });
    return { ...base, method: 'GET', url: '', headers: [], body: [] };
  }

  let { url } = target;
  while (CONTINUATION.test(cursor.peek()?.text ?? '')) url += cursor.next()?.trimmed ?? '';
  url = withoutVersion(url);

  const headers = parseHeaders(cursor, issues);
  const body = parseBody(cursor, scripts, issues);
  issues.push(...methodIssues(target.method, requestLine.number));
  return { ...base, method: target.method, url, headers, body };
}

function parsePrelude(cursor: Cursor, doc: HttpFileDocument): Prelude {
  const prelude: Prelude = { settings: {}, scripts: {}, issues: [] };
  for (let line = cursor.peek(); line; line = cursor.peek()) {
    const { trimmed, number } = line;
    const script = SCRIPT_OPEN.exec(trimmed);
    const include = INCLUDE.exec(trimmed);
    const variable = FILE_VARIABLE.exec(trimmed);
    if (script?.[1] === '<') {
      cursor.next();
      const text = cursor.script(script[2] ?? '', () => {
        const message = 'the pre-request script has no closing "%}", so its request is not read';
        prelude.issues.push({ effect: 'blocks', kind: 'script-end', line: number, message });
      });
      addScript(prelude.scripts, 'pre', text, number, prelude.issues);
      continue;
    }
    if (include) {
      prelude.issues.push({
        effect: 'blocks',
        kind: 'script-file',
        line: number,
        message: `the pre-request script ${include[3]} can't run, and it may change the request`,
      });
    } else if (variable) {
      addVariable(doc, variable[1] ?? '', variable[2] ?? '', number);
    } else if (IMPORT_OR_RUN.test(trimmed)) {
      doc.issues.push({
        effect: 'note',
        kind: 'import',
        line: number,
        message: `"${trimmed}" is not supported; requests from other files don't run`,
      });
    } else if (COMMENT.test(trimmed)) {
      addDirective(prelude, trimmed, number);
    } else if (trimmed !== '') {
      return prelude;
    }
    cursor.next();
  }
  return prelude;
}

function addVariable(doc: HttpFileDocument, name: string, value: string, line: number): void {
  const variable: HttpFileVariable = { name, value: value.trim(), line };
  doc.variables.push(variable);
  if (/\\[nrt]/.test(value)) {
    doc.issues.push({
      effect: 'note',
      kind: 'variable-escape',
      line,
      message: `the backslash in @${name} is kept as written; the REST Client reads it as an escape`,
    });
  }
}

function addDirective(prelude: Prelude, comment: string, line: number): void {
  const [, directive = '', rest = ''] = DIRECTIVE.exec(comment) ?? [];
  const value = rest.trim();
  const issue = (effect: HttpFileIssue['effect'], kind: string, message: string) =>
    prelude.issues.push({ effect, kind, line, message });
  switch (directive.toLowerCase()) {
    case '':
      return;
    case 'name':
      if (value) prelude.refName = value;
      return;
    case 'no-redirect':
      prelude.settings.followRedirects = false;
      return;
    case 'no-cookie-jar':
      prelude.settings.disableCookieJar = true;
      return;
    case 'no-auto-encoding':
      prelude.settings.encodeUrlAutomatically = false;
      return;
    case 'note':
      issue('note', 'confirm', 'the author asks for a confirmation before this request is sent');
      return;
    case 'prompt':
      issue('blocks', 'prompt', `"@prompt ${value}" asks for a value, which is not supported`);
      return;
    case 'disabled':
      issue('blocks', 'disabled', 'the request is marked @disabled');
      return;
    default:
      if (NOTED_DIRECTIVES.has(directive.toLowerCase())) {
        issue('note', 'directive', `"@${directive}" is not supported and has no effect`);
      }
  }
}

/** Another tool's globals. `pm.response.json()` is not one: it hangs off `pm`. */
const FOREIGN_GLOBAL = /(?<![.\w$])(client|request|response)\s*\./g;
const OWN_GLOBAL = /(?<![.\w$])(?:rs|pm)\s*\./;

function usesForeignGlobal(text: string): boolean {
  const own = new Set([...text.matchAll(DECLARED)].map(([, name]) => name));
  return [...text.matchAll(FOREIGN_GLOBAL)].some(([, name]) => !own.has(name));
}

function addScript(
  scripts: HttpFileScripts,
  phase: 'pre' | 'test',
  text: string,
  line: number,
  issues: HttpFileIssue[]
): void {
  if (!text) return;
  const own = OWN_GLOBAL.test(text) && !usesForeignGlobal(text);
  const foreign = phase === 'pre' ? 'foreignPre' : 'foreignTest';
  const key = own ? phase : foreign;
  scripts[key] = scripts[key] ? `${scripts[key]}\n${text}` : text;
  if (own) return;
  issues.push(
    phase === 'pre'
      ? {
          effect: 'blocks',
          kind: 'pre-request-script',
          line,
          message:
            "the pre-request script is written for another tool and can't run, and it may change the request",
        }
      : {
          effect: 'note',
          kind: 'response-handler',
          line,
          message: `response handler not run${/client\s*\.\s*test/.test(text) ? ' (client.test)' : ''}`,
        }
  );
}

function parseRequestLine(line: string): { method: string; url: string } | undefined {
  const text = withoutVersion(line);
  const [, method, url] = REQUEST_LINE.exec(text) ?? [];
  if (method && url) return { method, url };
  const bare = BARE_URL_LINE.exec(text)?.[1];
  return bare ? { method: 'GET', url: bare } : undefined;
}

function methodIssues(method: string, line: number): HttpFileIssue[] {
  const name = method.toUpperCase();
  if (OTHER_PROTOCOLS.has(name)) {
    return [
      {
        effect: 'blocks',
        kind: 'protocol',
        line,
        message: `${name} requests can't run from a .http file`,
      },
    ];
  }
  const check = checkHttpMethod(method);
  return check.ok ? [] : [{ effect: 'blocks', kind: 'method', line, message: check.error }];
}

function parseHeaders(cursor: Cursor, issues: HttpFileIssue[]): HttpFileRequest['headers'] {
  const headers: HttpFileRequest['headers'] = [];
  for (let line = cursor.peek(); line; line = cursor.peek()) {
    if (line.trimmed === '') {
      cursor.next();
      break;
    }
    if (SCRIPT_OPEN.test(line.trimmed) || RESPONSE_LINK.test(line.trimmed)) break;
    if (!COMMENT.test(line.trimmed)) {
      const [, name, value = ''] = HEADER_LINE.exec(line.text) ?? [];
      if (!name || line.trimmed.startsWith('@')) {
        issues.push({
          effect: 'note',
          kind: 'body-start',
          line: line.number,
          message: 'this line is not a header, so the body starts here',
        });
        break;
      }
      headers.push({ name: name.trim(), value: value.trim(), line: line.number });
    }
    cursor.next();
  }
  return headers;
}

function parseBody(
  cursor: Cursor,
  scripts: HttpFileScripts,
  issues: HttpFileIssue[]
): HttpFileBodyPart[] {
  const lines: Line[] = [];
  for (let line = cursor.next(); line; line = cursor.next()) {
    const script = SCRIPT_OPEN.exec(line.trimmed);
    if (script?.[1] === '>') {
      addScript(scripts, 'test', cursor.script(script[2] ?? ''), line.number, issues);
    } else {
      lines.push(line);
    }
  }
  const own = lines.slice(0, bodyEnd(lines));
  for (const line of lines.slice(own.length)) {
    const issue = trailerIssue(line);
    if (issue) issues.push(issue);
  }
  const comment = own.find((line) => /^#\s/.test(line.text));
  if (comment) {
    issues.push({
      effect: 'note',
      kind: 'body-comment',
      line: comment.number,
      message: 'a line starting with # inside the body is sent as part of it',
    });
  }
  return bodyParts(own);
}

/**
 * Where the body ends: before the response links and handler files that follow it, and
 * any comments after those. The same text inside the body is content. A link that has a
 * blank line above it can name any file; one directly under a body line has to look like
 * a file, or a quoted `>> see you there` would be taken for one.
 */
function bodyEnd(lines: readonly Line[]): number {
  let end = lines.length;
  for (let i = end - 1; i >= 0; i--) {
    const text = lines[i]?.trimmed ?? '';
    const target = RESPONSE_LINK.exec(text)?.[1];
    if (HANDLER_FILE.test(text) || (target && (!lines[i - 1]?.trimmed || FILE_TARGET.test(target))))
      end = i;
    else if (text !== '' && !COMMENT.test(text)) break;
  }
  return end;
}

function trailerIssue({ trimmed, number }: Line): HttpFileIssue | undefined {
  const handler = HANDLER_FILE.exec(trimmed)?.[1];
  if (handler) {
    return {
      effect: 'note',
      kind: 'response-handler',
      line: number,
      message: `response handler not run (${handler})`,
    };
  }
  const target = RESPONSE_LINK.exec(trimmed)?.[1];
  if (!target) return undefined;
  // A link can name any file, so one that reads like prose may have been body text.
  return FILE_TARGET.test(target)
    ? {
        effect: 'note',
        kind: 'response-link',
        line: number,
        message: `the response is not saved or compared (${trimmed})`,
      }
    : {
        effect: 'note',
        kind: 'response-link-text',
        line: number,
        message: `left out of the body: ${trimmed}`,
      };
}

function bodyParts(lines: readonly Line[]): HttpFileBodyPart[] {
  const parts: HttpFileBodyPart[] = [];
  let text: string[] = [];
  const flush = (last: boolean) => {
    if (text.length > 0) parts.push({ text: `${text.join('\n')}${last ? '' : '\n'}` });
    text = [];
  };
  for (const line of lines) {
    const [, expand, encoding, path] = INCLUDE.exec(line.trimmed) ?? [];
    if (path === undefined) {
      text.push(line.text);
      continue;
    }
    flush(false);
    parts.push({
      path,
      expand: expand === '@',
      ...(encoding ? { encoding } : {}),
      line: line.number,
    });
    // The line break after the file belongs to the text that follows.
    text.push('');
  }
  flush(true);
  return trimParts(parts);
}

/** Blank lines around the body are layout. */
function trimParts(parts: HttpFileBodyPart[]): HttpFileBodyPart[] {
  const out = [...parts];
  const first = out[0];
  if (first && 'text' in first) out[0] = { text: first.text.trimStart() };
  const last = out.at(-1);
  if (last && 'text' in last) out[out.length - 1] = { text: last.text.trimEnd() };
  return out.filter((part) => !('text' in part) || part.text !== '');
}
