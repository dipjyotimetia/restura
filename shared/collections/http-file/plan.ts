/**
 * What one request of a `.http` file needs before it can be sent, worked out from its
 * text, and the variables of one send, worked out from everything else known by then.
 */
import {
  hasVariableToken,
  replaceVariableTokens,
  scanVariableTokens,
} from '../../variables/tokens';
import {
  type HttpFileEnvironmentRead,
  httpFileHelper,
  type ReadHttpFileEnvironment,
} from './dynamic';
import {
  type HttpFileReference,
  type HttpFileResponse,
  parseHttpFileReference,
  readHttpFileReference,
} from './references';
import type { HttpFileIssue, HttpFileRequest, HttpFileVariable } from './types';
import type { HttpFileVariables } from './variables';

export interface HttpFileNeed {
  /** The token's name, as written. */
  token: string;
  reference: HttpFileReference;
  /** The plan of the request whose response is read. */
  source: HttpFilePlan;
}

export interface HttpFilePlan {
  /** The id of the request in the collection. */
  id: string;
  name: string;
  lines: HttpFileRequest['lines'];
  /** The file's; `lines.request` says which definition of a name this request sees. */
  variables: HttpFileVariables;
  /** The `{{tokens}}` written in the request. */
  tokens: ReadonlySet<string>;
  /** What it reads from earlier responses and from the machine, its `@variables` followed. */
  needs: HttpFileNeed[];
  environment: HttpFileEnvironmentRead[];
  /** Tokens that can't be given a value, and why. */
  unusable: ReadonlyMap<string, string>;
  issues: HttpFileIssue[];
  /** The line of an `import` or `run`: a name without a value may come from that file. */
  importLine?: number;
  /** An `Authorization` header that is sent as text. */
  authorization?: string;
}

/** The first reason never to send, with its line. */
export function httpFileBlock(plan: Pick<HttpFilePlan, 'issues'>): string | undefined {
  const issue = plan.issues.find((i) => i.effect === 'blocks' && !i.viaVariable);
  return issue && `line ${issue.line}: ${issue.message}`;
}

const names = (text: string) => scanVariableTokens(text).map(({ name }) => name);
const cycleMessage = (name: string, path: readonly string[]) =>
  `@${name} refers to itself (${[...path, name].join(' → ')})`;
/** `{{%name}}` is the value percent-encoded (REST Client). */
const plain = (name: string) => name.replace(/^%/, '');

/** `@a = {{b}}`, `@b = {{c}}`, …: how far, and how many for one request. */
const MAX_VARIABLE_DEPTH = 50;
const MAX_VARIABLES_OF_REQUEST = 1000;
/** The `@variables` of one send together: `@b = {{a}}{{a}}` doubles with each line. */
const MAX_EXPANDED_LENGTH = 20 * 1024 * 1024;

/** `sent` is every text of the request that goes out. `earlier` holds the nearest plan above for each name. */
export function planHttpFileRequest(
  id: string,
  request: HttpFileRequest,
  sent: readonly string[],
  variables: HttpFileVariables,
  earlier: ReadonlyMap<string, HttpFilePlan>,
  allNames: ReadonlySet<string>
): HttpFilePlan {
  const line = request.lines.request;
  const plan: HttpFilePlan = {
    id,
    name: request.name,
    lines: request.lines,
    variables,
    tokens: new Set(sent.flatMap(names)),
    needs: [],
    environment: [],
    unusable: new Map(),
    issues: [...request.issues],
  };
  const visited = new Set<string>();
  const unusable = plan.unusable as Map<string, string>;

  const visit = (token: string, at: number, path: readonly string[]) => {
    const name = plain(token);
    const variable = variables.get(name, line);
    const block = (kind: string, message: string) => {
      if (kind !== 'variable-cycle') unusable.set(name, message);
      plan.issues.push({
        effect: 'blocks',
        kind,
        line: at,
        message,
        ...(path.length > 0 ? { viaVariable: true } : {}),
      });
    };
    if (path.includes(name)) {
      block('variable-cycle', cycleMessage(name, path));
      return;
    }
    if (visited.has(name)) return;
    if (
      path.length >= MAX_VARIABLE_DEPTH ||
      visited.size >= MAX_VARIABLES_OF_REQUEST ||
      !variables.takeStep()
    ) {
      block('variable-limit', 'the request uses too many variables, or too many inside each other');
      return;
    }
    visited.add(name);
    if (name.startsWith('$')) {
      const helper = httpFileHelper(name);
      if (helper.kind === 'environment') {
        plan.environment.push({ source: helper.source, name: helper.name });
      } else if (helper.kind === 'unsupported') {
        block('helper', `{{${name}}} is not supported`);
      }
      return;
    }
    if (variable) {
      for (const inner of names(variable.value)) visit(inner, variable.line, [...path, name]);
      return;
    }
    const parsed = parseHttpFileReference(name);
    if (!parsed) return;
    if ('error' in parsed) {
      block('reference', parsed.error);
      return;
    }
    const wanted = parsed.reference.request;
    const source = earlier.get(wanted);
    if (source) plan.needs.push({ token: name, reference: parsed.reference, source });
    else {
      block(
        'reference',
        allNames.has(wanted)
          ? `{{${name}}} refers to "${wanted}", which comes later in the file`
          : `{{${name}}} refers to "${wanted}", but no request in this file has that name`
      );
    }
  };
  for (const token of plan.tokens) visit(token, line, []);
  return plan;
}

/** Every name the request uses, its `@variables` followed unless `known` has the name. */
export function httpFileUses(
  plan: Pick<HttpFilePlan, 'tokens' | 'variables' | 'lines'>,
  known: Readonly<Record<string, string>>
): Set<string> {
  const uses = new Set<string>();
  const queue = [...plan.tokens];
  for (let token = queue.pop(); token !== undefined; token = queue.pop()) {
    const name = plain(token);
    if (uses.has(name)) continue;
    uses.add(name);
    const variable = plan.variables.get(name, plan.lines.request);
    if (!variable || Object.hasOwn(known, name)) continue;
    for (const inner of names(variable.value)) queue.push(inner);
  }
  return uses;
}

/** The `@variables` it uses that `known` replaces. */
export function httpFileOverridden(
  plan: Pick<HttpFilePlan, 'tokens' | 'variables' | 'lines'>,
  known: Readonly<Record<string, string>>
): HttpFileVariable[] {
  return [...httpFileUses(plan, known)]
    .filter((name) => Object.hasOwn(known, name))
    .flatMap((name) => plan.variables.get(name, plan.lines.request) ?? []);
}

export interface HttpFileSendInput {
  /** Beats the file: environment, `--env-var`, data row, scripts. */
  known: Readonly<Record<string, string>>;
  /** The file beats it: `--globals`. */
  fallback?: Readonly<Record<string, string>>;
  /** The last response to a request, by its plan's id. */
  response: (id: string) => HttpFileResponse | undefined;
  readEnvironment?: ReadHttpFileEnvironment;
  /** Names the environment sets to something that can't be used, and why. */
  unusable?: Readonly<Record<string, string>>;
  /**
   * Values that helpers in `@variables` made. Pass the same map to work a send out again:
   * a script may have used them.
   */
  made?: Map<string, string>;
}

export interface HttpFileSend {
  /** Every variable of this send, for a single pass over the request's text. */
  vars: Record<string, string>;
  /** Why the request must not go out: a value it needs is not there. */
  refusal?: string;
  /** What goes out as written: a name without a value, or a value that holds `{{…}}`. */
  warnings: string[];
}

/** `AWS <id> <key> …` and `Cognito <user> <password> …`: the REST Client signs these. */
const SIGNED_BY_EDITOR = /^(?:aws|cognito)\s+\S+\s+\S/i;
/** Encoded credentials have neither a colon nor a space. */
const READABLE_CREDENTIALS = /^basic\s+[^\s:]+(?:\s+|:)\S/i;

/** The variables of one send. `@variables` are worked out here, with the rest known. */
export function resolveHttpFileSend(plan: HttpFilePlan, input: HttpFileSendInput): HttpFileSend {
  const {
    known,
    fallback = {},
    unusable = {},
    response,
    readEnvironment,
    made = new Map(),
  } = input;
  const unset = new Set<string>();
  const literal = new Set<string>();
  const done = new Map<string, string | undefined>();
  const refusals = new Map<string, string>();
  let expanded = 0;

  const lookup = (token: string, path: readonly string[]): string | undefined => {
    const name = plain(token);
    if (token !== name) {
      const value = lookup(name, path);
      return value === undefined ? undefined : encodeURIComponent(value);
    }
    if (name.startsWith('$')) return helper(name);
    if (Object.hasOwn(known, name)) {
      if (hasVariableToken(known[name] ?? '')) literal.add(name);
      return known[name];
    }
    if (Object.hasOwn(unusable, name)) {
      refusals.set(name, unusable[name] ?? name);
      return undefined;
    }
    if (path.includes(name)) {
      refusals.set(name, cycleMessage(name, path));
      return undefined;
    }
    if (done.has(name)) return done.get(name);
    if (path.length >= MAX_VARIABLE_DEPTH) {
      refusals.set(name, `@${path[0]} has too many variables inside each other`);
      return undefined;
    }
    const variable = variables.get(name, plan.lines.request);
    const need = needs.get(name);
    let value: string | undefined;
    if (variable) {
      let place = 0;
      value = replaceVariableTokens(variable.value, (inner, raw) => {
        place += 1;
        const key = `${place} ${name}`;
        const found = made.get(key) ?? lookup(inner, [...path, name]);
        if (found !== undefined && inner.startsWith('$')) made.set(key, found);
        const text = found ?? raw;
        expanded += text.length;
        if (expanded <= MAX_EXPANDED_LENGTH) return text;
        refusals.set(name, `@${name} is larger than 20 MB with its variables replaced`);
        return '';
      });
    } else if (need) {
      value = fromResponse(need);
    } else if (Object.hasOwn(fallback, name)) {
      value = fallback[name];
    } else {
      refuse(name);
    }
    done.set(name, value);
    return value;
  };

  const refuse = (name: string) => {
    const reason = plan.unusable.get(name);
    if (reason) refusals.set(name, reason);
    else if (!name.startsWith('$')) unset.add(name);
  };

  const helper = (name: string): string | undefined => {
    const found = httpFileHelper(name);
    if (found.kind === 'value') return found.make();
    if (found.kind === 'unsupported') {
      refuse(name);
      return undefined;
    }
    const read = readEnvironment?.(found) ?? { refusal: `{{${name}}} can't be read here` };
    if ('value' in read) return read.value;
    refusals.set(name, read.refusal);
    return undefined;
  };

  const fromResponse = (need: HttpFileNeed): string | undefined => {
    const { source, reference, token } = need;
    const last = response(source.id);
    const value = last && readHttpFileReference(reference, last);
    if (value === undefined) {
      const wanted = token.replace(/^[\w-]+\.response\.(?:body\.)?/, '');
      refusals.set(
        token,
        last
          ? `${source.name} returned no value for ${wanted} (status ${last.status})`
          : `${source.name} has no response yet, and {{${token}}} needs one`
      );
    }
    return value;
  };

  const { variables } = plan;
  const needs = new Map(plan.needs.map((need) => [need.token, need]));
  const vars: Record<string, string> = { ...fallback };
  for (const token of plan.tokens) {
    const value = lookup(token, []);
    // The executor makes a helper's value where it stands, a new one for each place.
    if (token.startsWith('$')) continue;
    if (value !== undefined) vars[token] = value;
  }
  const authorization = replaceVariableTokens(
    plan.authorization ?? '',
    (token, raw) => lookup(token, []) ?? raw
  );
  if (SIGNED_BY_EDITOR.test(authorization)) {
    refusals.set(
      'Authorization',
      'the Authorization header has to be signed, which is not supported'
    );
  } else if (READABLE_CREDENTIALS.test(authorization)) {
    const how = 'Write "Basic {{user}} {{password}}"';
    refusals.set(
      'Authorization',
      `the Authorization header is a readable name and password once its variables are replaced. ${how}`
    );
  }
  const [missing] = unset;
  if (plan.importLine !== undefined && missing !== undefined) {
    const from = `the file that line ${plan.importLine} names, which is not read`;
    refusals.set(missing, `{{${missing}}} has no value, and may come from ${from}`);
  }
  const warnings = [
    ...[...unset].map((name) => `{{${name}}} has no value and goes out as written`),
    ...[...literal].map(
      (name) => `the value of {{${name}}} holds {{…}}, which goes out as written`
    ),
  ];
  // A script reads the rest by name. What they lack is no reason to stop this send.
  const needed = [...refusals.values()][0];
  for (const name of variables.names()) {
    const value = lookup(name, []);
    if (value !== undefined) vars[name] = value;
  }
  Object.assign(vars, known);
  return { vars, warnings, ...(needed === undefined ? {} : { refusal: `not sent: ${needed}` }) };
}
